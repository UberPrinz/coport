#include <node_api.h>
#include <sys/event.h>
#include <sys/ioctl.h>
#include <IOKit/serial/ioss.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

static napi_value queued_read_bytes(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1], result;
    int32_t fd;
    int count;
    if (napi_get_cb_info(env, info, &argc, args, 0, 0) != napi_ok
        || argc != 1 || napi_get_value_int32(env, args[0], &fd) != napi_ok
        || ioctl(fd, FIONREAD, &count) != 0) {
        napi_throw_error(env, 0, "FIONREAD failed");
        return 0;
    }
    napi_create_int32(env, count, &result);
    return result;
}

static napi_value peer_uid(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1], result;
    int32_t fd;
    uid_t uid;
    gid_t gid;
    if (napi_get_cb_info(env, info, &argc, args, 0, 0) != napi_ok
        || argc != 1 || napi_get_value_int32(env, args[0], &fd) != napi_ok
        || getpeereid(fd, &uid, &gid) != 0) {
        napi_get_null(env, &result);
        return result;
    }
    napi_create_uint32(env, uid, &result);
    return result;
}

// EVFILT_READ reports EV_EOF even if libuv has paused reading queued bytes.
static napi_value peer_ended(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1], result;
    int32_t fd;
    bool ended = true;
    if (napi_get_cb_info(env, info, &argc, args, 0, 0) == napi_ok
        && argc == 1 && napi_get_value_int32(env, args[0], &fd) == napi_ok) {
        int queue = kqueue();
        if (queue >= 0) {
            struct kevent watch, event;
            struct timespec now = {0};
            EV_SET(&watch, fd, EVFILT_READ, EV_ADD | EV_ONESHOT, 0, 0, NULL);
            int count = kevent(queue, &watch, 1, &event, 1, &now);
            ended = count < 0 || (count == 1 && (event.flags & (EV_EOF | EV_ERROR)));
            close(queue);
        }
    }
    napi_get_boolean(env, ended, &result);
    return result;
}

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    bool opening, rtscts, xon, xoff, xany;
    char path[PATH_MAX], parity[8];
    int fd, bits, stops, error;
    uint32_t rate;
    const char *stage, *call;
} serial_job;

static int failed(serial_job *job, const char *stage, const char *call) {
    job->error = errno;
    job->stage = stage;
    job->call = call;
    return -1;
}

static bool standard_speed(uint32_t rate) {
    const speed_t rates[] = {B50, B75, B110, B134, B150, B200, B300, B600, B1200,
        B1800, B2400, B4800, B7200, B9600, B14400, B19200, B28800, B38400, B57600,
        B76800, B115200, B230400};
    for (size_t i = 0; i < sizeof(rates) / sizeof(*rates); i++)
        if (rate == rates[i]) return true;
    return false;
}

static int set_speed(serial_job *job) {
    speed_t speed = (speed_t)job->rate;
    if (!standard_speed(job->rate)) {
        if (ioctl(job->fd, IOSSIOSPEED, &speed) < 0) return failed(job, "set_speed", "IOSSIOSPEED");
        return 0;
    }
    struct termios t;
    if (tcgetattr(job->fd, &t) < 0) return failed(job, "tcgetattr", "tcgetattr");
    if (cfsetispeed(&t, speed) < 0) return failed(job, "set_speed", "cfsetispeed");
    if (cfsetospeed(&t, speed) < 0) return failed(job, "set_speed", "cfsetospeed");
    if (tcsetattr(job->fd, TCSANOW, &t) < 0) return failed(job, "set_speed", "tcsetattr");
    return 0;
}

static int configure(serial_job *job) {
    struct termios t;
    if (flock(job->fd, LOCK_EX | LOCK_NB) < 0) return failed(job, "lock", "flock");
    if (tcgetattr(job->fd, &t) < 0) return failed(job, "tcgetattr", "tcgetattr");
    cfmakeraw(&t);
    t.c_cflag = CLOCAL | CREAD | HUPCL;
    const tcflag_t widths[] = {CS5, CS6, CS7, CS8};
    t.c_cflag |= widths[job->bits - 5];
    if (job->stops == 2) t.c_cflag |= CSTOPB;
    if (strcmp(job->parity, "none")) t.c_cflag |= PARENB;
    if (!strcmp(job->parity, "odd")) t.c_cflag |= PARODD;
    if (job->rtscts) t.c_cflag |= CRTSCTS;
    t.c_iflag = (job->xon ? IXON : 0) | (job->xoff ? IXOFF : 0) | (job->xany ? IXANY : 0);
    t.c_cc[VMIN] = 1;
    t.c_cc[VTIME] = 0;
    if (tcsetattr(job->fd, TCSANOW, &t) < 0) return failed(job, "tcsetattr", "tcsetattr");
    if (set_speed(job) < 0) return -1;
    if (tcflush(job->fd, TCIOFLUSH) < 0) return failed(job, "tcflush", "tcflush");
    return 0;
}

static void serial_execute(napi_env env, void *data) {
    serial_job *job = data;
    if (job->opening) {
        job->fd = open(job->path, O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);
        if (job->fd < 0) failed(job, "open", "open");
        else if (configure(job) < 0) close(job->fd);
    } else {
        int pending;
        if (ioctl(job->fd, TIOCOUTQ, &pending) < 0) failed(job, "tiocoutq", "TIOCOUTQ");
        else if (pending) {
            errno = EBUSY;
            failed(job, "tiocoutq", "TIOCOUTQ");
        } else set_speed(job);
    }
}

static napi_value string(napi_env env, const char *s) {
    napi_value value;
    napi_create_string_utf8(env, s, NAPI_AUTO_LENGTH, &value);
    return value;
}

static void serial_complete(napi_env env, napi_status status, void *data) {
    serial_job *job = data;
    napi_value value;
    if (status != napi_ok && !job->error) {
        errno = ECANCELED;
        failed(job, "async", "async_work");
    }
    if (job->error) {
        napi_value error;
        napi_create_error(env, NULL, string(env, strerror(job->error)), &error);
        napi_create_int32(env, job->error, &value);
        napi_set_named_property(env, error, "errno", value);
        napi_set_named_property(env, error, "syscall", string(env, job->call));
        napi_set_named_property(env, error, "stage", string(env, job->stage));
        napi_reject_deferred(env, job->deferred, error);
    } else {
        if (job->opening) napi_create_int32(env, job->fd, &value);
        else napi_get_undefined(env, &value);
        napi_resolve_deferred(env, job->deferred, value);
    }
    if (job->work) napi_delete_async_work(env, job->work);
    free(job);
}

static napi_value property(napi_env env, napi_value obj, const char *name) {
    napi_value v = NULL;
    napi_get_named_property(env, obj, name, &v);
    return v;
}

static bool read_string(napi_env env, napi_value value, char *buf, size_t capacity) {
    size_t len;
    return napi_get_value_string_utf8(env, value, NULL, 0, &len) == napi_ok && len && len < capacity
        && napi_get_value_string_utf8(env, value, buf, capacity, NULL) == napi_ok && strlen(buf) == len;
}

static bool options(napi_env env, napi_value obj, serial_job *job) {
    double bits, stops;
    if (!read_string(env, property(env, obj, "path"), job->path, sizeof(job->path))
        || !read_string(env, property(env, obj, "parity"), job->parity, sizeof(job->parity))
        || (strcmp(job->parity, "none") && strcmp(job->parity, "even") && strcmp(job->parity, "odd"))
        || napi_get_value_double(env, property(env, obj, "dataBits"), &bits) != napi_ok
        || !(bits >= 5 && bits <= 8 && bits == floor(bits))
        || napi_get_value_double(env, property(env, obj, "stopBits"), &stops) != napi_ok
        || (stops != 1 && stops != 2)) return false;
    job->bits = (int)bits;
    job->stops = (int)stops;
    return napi_get_value_bool(env, property(env, obj, "rtscts"), &job->rtscts) == napi_ok
        && napi_get_value_bool(env, property(env, obj, "xon"), &job->xon) == napi_ok
        && napi_get_value_bool(env, property(env, obj, "xoff"), &job->xoff) == napi_ok
        && napi_get_value_bool(env, property(env, obj, "xany"), &job->xany) == napi_ok;
}

static napi_value submit(napi_env env, napi_callback_info info) {
    napi_value args[2], promise;
    size_t argc = 2;
    void *mode;
    napi_get_cb_info(env, info, &argc, args, NULL, &mode);
    serial_job *job = calloc(1, sizeof(*job));
    if (!job) {
        napi_throw_error(env, NULL, "Cannot allocate serial operation");
        return NULL;
    }
    napi_create_promise(env, &job->deferred, &promise);
    job->opening = mode != NULL;
    double rate, fd;
    napi_valuetype type;
    bool valid = job->opening
        ? argc == 1 && napi_typeof(env, args[0], &type) == napi_ok && type == napi_object && options(env, args[0], job)
        : argc == 2 && napi_get_value_double(env, args[0], &fd) == napi_ok && fd >= 0 && fd <= INT_MAX && fd == floor(fd);
    if (!valid || napi_get_value_double(env, job->opening ? property(env, args[0], "baudRate") : args[1], &rate) != napi_ok
        || !(rate >= 1 && rate <= UINT32_MAX && rate == floor(rate))) {
        errno = EINVAL;
        failed(job, "validate", job->opening ? "openSerialPort" : "setBaudRate");
        serial_complete(env, napi_ok, job);
        return promise;
    }
    job->rate = (uint32_t)rate;
    if (!job->opening) job->fd = (int)fd;
    if (napi_create_async_work(env, NULL, string(env, "serial operation"), serial_execute, serial_complete, job, &job->work) != napi_ok
        || napi_queue_async_work(env, job->work) != napi_ok) {
        errno = EIO;
        failed(job, "async", "async_work");
        serial_complete(env, napi_ok, job);
    }
    return promise;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "queuedReadBytes", NAPI_AUTO_LENGTH, queued_read_bytes, 0, &fn);
    napi_set_named_property(env, exports, "queuedReadBytes", fn);
    napi_create_function(env, "peerUid", NAPI_AUTO_LENGTH, peer_uid, 0, &fn);
    napi_set_named_property(env, exports, "peerUid", fn);
    napi_create_function(env, "peerEnded", NAPI_AUTO_LENGTH, peer_ended, 0, &fn);
    napi_set_named_property(env, exports, "peerEnded", fn);
    napi_create_function(env, "openSerialPort", NAPI_AUTO_LENGTH, submit, (void *)1, &fn);
    napi_set_named_property(env, exports, "openSerialPort", fn);
    napi_create_function(env, "setBaudRate", NAPI_AUTO_LENGTH, submit, NULL, &fn);
    napi_set_named_property(env, exports, "setBaudRate", fn);
    return exports;
}
