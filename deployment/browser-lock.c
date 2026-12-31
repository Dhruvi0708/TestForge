#include <errno.h>
#include <seccomp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

int main(int argc, char **argv) {
  scmp_filter_ctx filter = seccomp_init(SCMP_ACT_ALLOW);
  if (!filter) return 70;
  const uint32_t denied = SCMP_ACT_ERRNO(EPERM);
  if (seccomp_rule_add(filter, denied, SCMP_SYS(socket), 1, SCMP_A0(SCMP_CMP_NE, AF_UNIX)) ||
      seccomp_rule_add(filter, denied, SCMP_SYS(socketpair), 1, SCMP_A0(SCMP_CMP_NE, AF_UNIX)) ||
      seccomp_rule_add(filter, denied, SCMP_SYS(io_uring_setup), 0) ||
      seccomp_rule_add(filter, denied, SCMP_SYS(io_uring_enter), 0) ||
      seccomp_rule_add(filter, denied, SCMP_SYS(io_uring_register), 0) ||
      seccomp_rule_add(filter, denied, SCMP_SYS(pidfd_getfd), 0) ||
      seccomp_rule_add(filter, denied, SCMP_SYS(setns), 0) ||
      seccomp_load(filter)) {
    fputs("Cannot apply required browser egress filter\n", stderr);
    return 70;
  }
  seccomp_release(filter);
  if (argc == 2 && strcmp(argv[1], "--self-test") == 0) {
    if (socket(AF_INET, SOCK_STREAM, 0) >= 0 || errno != EPERM) return 70;
    if (socket(AF_INET6, SOCK_DGRAM, 0) >= 0 || errno != EPERM) return 70;
    if (socket(AF_UNIX, SOCK_STREAM, 0) < 0) return 70;
    return 0;
  }
  const char *chromium = getenv("TESTFORGE_REAL_CHROMIUM");
  if (!chromium || chromium[0] != '/') return 70;
  argv[0] = (char *)chromium;
  execv(chromium, argv);
  perror("Cannot launch Chromium");
  return 70;
}
