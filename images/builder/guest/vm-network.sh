#!/usr/bin/env bash
# Network of the virtual machine (QEMU's user network, no route to anything but the container around it, which itself only
# reaches the egress proxy). Jobs need no proxy setting: ports 443 and 80 of public addresses are redirected to it.
set -euo pipefail
ip link set lo up
ip address add 198.18.77.15/24 dev eth0
ip link set eth0 up
ip route add default via 198.18.77.2
printf '127.0.0.1 localhost\n127.0.1.1 builder\n' > /etc/hosts
# Not a loopback address: Docker would replace it in the containers by public servers, which nothing here can reach.
printf 'nameserver 198.18.77.15\n' > /etc/resolv.conf
iptables -t nat -N WAY_OUT
# Private and local addresses are left alone: containers of the job talk to each other directly.
for range in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3; do
  iptables -t nat -A WAY_OUT -d "$range" -j RETURN
done
iptables -t nat -A WAY_OUT -p tcp --dport 443 -j REDIRECT --to-ports 12345
iptables -t nat -A WAY_OUT -p tcp --dport 80 -j REDIRECT --to-ports 12346
iptables -t nat -I OUTPUT -j WAY_OUT
iptables -t nat -I PREROUTING -j WAY_OUT
