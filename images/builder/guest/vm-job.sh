#!/usr/bin/env bash
# The job of this virtual machine: the runner, with the just-in-time configuration vm.sh hands over through the firmware
# (fw_cfg), valid for one job. `trial`, set by tests/builder-test.sh only, runs a script in its place.
set -euo pipefail
modprobe qemu_fw_cfg
given=/sys/firmware/qemu_fw_cfg/by_name/opt/runner-ci
read_given() { cat "$given/$1/raw" 2>/dev/null || true; }
echo "builder: system ready $(cut -d' ' -f1 /proc/uptime) s after its start"
cd /home/runner
if [ -e "$given/trial" ]; then
  read_given trial > /tmp/trial.sh
  command=(bash /tmp/trial.sh)
else
  command=(./run.sh --jitconfig "$(read_given jit)")
fi
# The job-started hook runs before every job; the workflow cannot change it: it is read before the job's first step.
exec setpriv --reuid=runner --regid=runner --init-groups --reset-env -- \
  env HOME=/home/runner USER=runner LANG=C.UTF-8 PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  ImageOS=ubuntu26 RUNNER_MANUALLY_TRAP_SIG=1 ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT=1 \
  ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/bin/job-started.sh RUNNER_CI_HOOK=1 ALLOWED_ACTORS="$(read_given actors)" "${command[@]}"
