#!/usr/bin/env bash
# One virtual machine, one job (started by entrypoint.sh as the runner user, with the group of /dev/kvm). Standard input: the
# just-in-time configuration of the runner. The machine starts on the image's disk, read-only; what the job writes goes to a
# file encrypted with a key that only this process holds, whose name is removed as soon as QEMU has opened it: nothing of a job
# can be read back from the host's disk, even after a power cut.
set -euo pipefail
dir=$(mktemp -d)   # in memory, 0700
cat > "$dir/jit"
printf '%s' "${ALLOWED_ACTORS:-}" > "$dir/actors"
given=(-fw_cfg "name=opt/runner-ci/jit,file=$dir/jit" -fw_cfg "name=opt/runner-ci/actors,file=$dir/actors")
[ -z "${VM_TRIAL:-}" ] || given+=(-fw_cfg "name=opt/runner-ci/trial,file=$VM_TRIAL")
# 1 GB of the container's limit is left to QEMU itself and to the relay.
limit=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || cat /sys/fs/cgroup/memory/memory.limit_in_bytes)
[[ "$limit" =~ ^[0-9]+$ ]] || { echo "no memory limit on the container (BUILDER_MEMORY_MAX): stopping" >&2; exit 1; }
memory=$(( limit / 1048576 - 1024 ))
(( memory >= 1024 )) || { echo "memory limit too low for a virtual machine (BUILDER_MEMORY_MAX): stopping" >&2; exit 1; }
find /overlay -mindepth 1 -mmin +5 -delete   # a file left by a container killed between the two lines below
head -c 32 /dev/urandom | base64 -w 0 > "$dir/key"
disk=$(mktemp /overlay/job.XXXXXXXX)
qemu-img create -q --object "secret,id=key,file=$dir/key" -f qcow2 -F qcow2 -b /opt/vm/disk.qcow2 \
  -o encrypt.format=luks,encrypt.key-secret=key,encrypt.iter-time=10 "$disk"
# The egress proxy, offered to the machine at 198.18.77.2:3128 (this container's loopback in QEMU's user network). Its name is
# resolved at each connection: a proxy recreated with another address is found again.
proxy=${http_proxy#http://}
socat "TCP-LISTEN:3128,bind=127.0.0.1,reuseaddr,fork,nodelay" "TCP:${proxy%/},nodelay" & relay=$!
# The processor's own virtualization is hidden (vmx, svm): the machine cannot start another one, the ground of the escapes
# published in 2026. -sandbox: QEMU gives up the system calls it does not need.
qemu-system-x86_64 -enable-kvm -cpu host,vmx=off,svm=off -smp "${VM_CPUS:-4}" -m "${memory}M" -M q35,usb=off,vmport=off \
  -nodefaults -no-user-config -display none -serial stdio -no-reboot -pidfile "$dir/pid" \
  -sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny \
  -object "secret,id=key,file=$dir/key" \
  -drive "file=$disk,if=virtio,format=qcow2,encrypt.key-secret=key,cache=unsafe,discard=unmap,detect-zeroes=unmap" \
  -netdev user,id=net,net=198.18.77.0/24,host=198.18.77.2,ipv6=off -device virtio-net-pci,netdev=net,romfile= \
  -device virtio-rng-pci "${given[@]}" \
  -kernel /opt/vm/vmlinuz -append "root=/dev/vda rw console=ttyS0 quiet panic=-1 net.ifnames=0 systemd.hostname=builder systemd.show_status=false" \
  </dev/null & machine=$!
trap 'kill "$machine" "$relay" 2>/dev/null || true' TERM INT
while [ ! -s "$dir/pid" ] && kill -0 "$machine" 2>/dev/null; do sleep 0.1; done
rm -f "$disk" "$dir/key" "$dir/jit"
rc=0; wait "$machine" || rc=$?
kill "$relay" 2>/dev/null || true
exit "$rc"
