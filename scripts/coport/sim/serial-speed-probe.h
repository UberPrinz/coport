// A PTY rejects IOSSIOSPEED before inspecting its argument. In the fixture
// addon only, compare the argument at the ioctl boundary against the test rate.
#include <IOKit/serial/ioss.h>
#include <sys/ioctl.h>
#include <termios.h>
#include <stdlib.h>
#include <errno.h>

static int probe_ioctl(int fd, unsigned long request, void *argument) {
    if (request == IOSSIOSPEED) {
        const char *expected = getenv("COPORT_FIXTURE_SPEED");
        if (expected && *(speed_t *)argument == strtoull(expected, NULL, 10)) return 0;
        errno = ERANGE;
        return -1;
    }
    return ioctl(fd, request, argument);
}
#define ioctl probe_ioctl
