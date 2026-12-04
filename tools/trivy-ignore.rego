# Findings Trivy leaves out (tools/trivy.sh, --ignore-policy). Each rule says why it cannot concern the stack.
package trivy

import rego.v1

default ignore := false

# Linux kernel headers (linux-libc-dev), pulled by build-essential to compile against the C library: a container runs the
# host's kernel, never the one these headers describe, so their CVEs (about 400 at v1.0.0, all kernel CVEs without a fix
# in the headers package) say nothing about the image and buried every other finding.
ignore if input.PkgName == "linux-libc-dev"
