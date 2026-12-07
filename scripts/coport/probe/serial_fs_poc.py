"""Serial filesystem research probe. Run with --pty for the local smoke test."""

import argparse
import base64
import contextlib
import fcntl
import gzip
import hashlib
import json
import os
import platform
import pty
import re
import secrets
import select
import statistics
import struct
import subprocess
import tempfile
import termios
import time
import tty
from collections import deque
from pathlib import Path

PORT = "/dev/cu.usbserial-A45P861Z"
IOSSIOSPEED = 0x80045402
STAGE1 = b""" (R=$?;S=$(stty -g 2>/dev/null);[ -n "$S" ]||exit 9;trap 'stty "$S" 2>/dev/null' 0;stty -echo;echo CoPoRt-FB1;L=;while IFS= read -r X && [ "$X" != CoPoRt-FB2 ];do L="$L $X";done;eval "$L";exit $R)"""
STAGE2 = r"""
stty raw opost -echo -isig -ixon -ixoff -icrnl -iexten min 0 time 100 || exit 9;
exec 2>/dev/null; N=NONCE; T=@$N@;
o(){ printf '\033]6974;%s;%s\007' "$N" "$*"; };
m(){ md5sum | cut -d' ' -f1; };
s(){ sha256sum | cut -d' ' -f1; };
o R;
while IFS=' ' read -t 10 -r tag q fn a b c d e; do
[ "$tag" = "$N" ] && [ "$q" != Q ] || break;
case "$fn" in
l) count=0; set --; emit(){ stat -c "$T"L' %f %s %Y %n' "$@" && count=$((count+$#)); }; for x in "$a"/* "$a"/.[!.]* "$a"/..?*; do
[ -e "$x" ] || [ -L "$x" ] || continue;
set -- "$@" "$x"; if [ "$#" -eq 64 ]; then emit "$@"; set --; fi; done;
[ "$#" -eq 0 ] || emit "$@"; o E "$q" 0 "$count";;
g) i=$b; end=$((b+c)); size=$(wc -c < "$a");
while [ "$i" -lt "$end" ]; do
blk(){ dd if="$a" bs="$d" skip="$i" count=1 2>/dev/null; };
o C "$q" "$i"; if [ "$e" = gz ]; then blk | gzip -1c; else blk; fi | base64 | sed 's/^/:/';
raw=$((size-i*d)); [ "$raw" -le "$d" ] || raw=$d;
o D "$q" "$i" "$raw" "$(blk | m)"; i=$((i+1)); done;;
f) o E "$q" 0 "$(head -c "$b" "$a" | s)";;
p) if [ -w "$a" ] && : > "$b"; then o E "$q" 0; else o E "$q" 1; fi;;
w|b) head -c "$b" > "$a.c"; if [ "$fn" = b ]; then base64 -d < "$a.c" > "$a.d" && mv -f "$a.d" "$a.c"; fi;
actual=$(m < "$a.c"); if [ "$actual" = "$c" ] && cat "$a.c" >> "$a"; then rc=0; else rc=74; fi;
rm -f "$a.c" "$a.d"; o E "$q" "$rc" "$actual";;
h) o E "$q" 0 "$(s < "$a")";;
v) mv -f "$a" "$b"; o E "$q" "$?";;
z) rm -f "$a" "${b:-$a}"; o E "$q" "$?";;
*) o E "$q" 64;;
esac; done; stty "$S"; o Z; exit $R
"""


class ConsoleDemux:
    def __init__(self, nonce, prompt):
        self.nonce = nonce
        self.prefix = b"\x1b]6974;" + nonce + b";"
        self.tag = b"@" + nonce + b"@L "
        self.prompt = prompt
        self.mode = "echo"
        self.echo = STAGE1
        self.buf = bytearray()
        self.line = bytearray()
        self.visible = bytearray()
        self.events = deque()
        self.chunk = False
        self.ready = False
        self.settle_start = None

    def finish_line(self):
        line = bytes(self.line)
        self.line.clear()
        body = line.rstrip(b"\r\n")
        if self.mode == "echo":
            if self.echo and body.startswith(self.echo):
                self.visible.extend(
                    line[len(self.echo) :] if body != self.echo else b""
                )
                self.echo = b""
            elif self.echo and body:
                length = 0
                for a, b in zip(body, self.echo):
                    if a != b:
                        break
                    length += 1
                self.echo = self.echo[length:]
                if length != len(body) or not length:
                    self.visible.extend(line[length:])
            elif body == b"CoPoRt-FB1":
                self.ready = True
            else:
                self.visible.extend(line)
        elif self.mode == "framed" and body.startswith(self.tag):
            self.events.append(("list", body[len(self.tag) :]))
        elif (
            self.mode == "framed"
            and self.chunk
            and re.fullmatch(rb":[A-Za-z0-9+/]+=*", body)
        ):
            self.events.append(("data", body[1:]))
        else:
            self.visible.extend(line)

    def feed(self, data):
        self.buf.extend(data)
        while self.buf and self.mode != "settle":
            if self.buf[0] == 27:
                if self.prefix.startswith(self.buf):
                    return
                if self.buf.startswith(self.prefix):
                    end = self.buf.find(7, len(self.prefix))
                    if end < 0:
                        return
                    fields = bytes(self.buf[len(self.prefix) : end]).decode().split()
                    del self.buf[: end + 1]
                    self.events.append(("frame", fields))
                    if fields[0] == "R":
                        self.mode = "framed"
                    elif fields[0] == "Z":
                        self.mode = "settle"
                        self.settle_start = time.monotonic()
                    elif fields[0] in ("C", "D"):
                        self.chunk = fields[0] == "C"
                    continue
            # Consume plain bytes up to the next frame or line ending.
            esc = self.buf.find(27, 1)
            nl = self.buf.find(10)
            end = min(
                i for i in (esc, nl + 1 if nl >= 0 else -1, len(self.buf)) if i > 0
            )
            self.line.extend(self.buf[:end])
            del self.buf[:end]
            if self.line.endswith(b"\n"):
                self.finish_line()

    def settled(self):
        tail = self.line + self.buf
        if self.visible or not self.prompt or tail != self.prompt:
            self.visible.extend(tail)
        self.buf.clear()
        self.line.clear()
        return bytes(self.visible)


class Link:
    def __init__(self, fd):
        self.fd = fd
        self.q = 0
        self.control_etx = 0
        self.observed = bytearray()

    def send(self, data, *, payload=False):
        if not payload and b"\x03" in data:
            raise ValueError("forbidden byte 0x03")
        view = memoryview(data)
        while view:
            if not select.select([], [self.fd], [], 4)[1]:
                raise TimeoutError("serial write")
            try:
                n = os.write(self.fd, view)
                if not payload:
                    self.control_etx += bytes(view[:n]).count(b"\x03")
                view = view[n:]
            except BlockingIOError:
                continue

    def receive(self, seconds):
        if select.select([self.fd], [], [], max(0, seconds))[0]:
            data = os.read(self.fd, 65536)
            self.observed.extend(data)
            return data
        return b""

    def until(self, predicate, timeout=8):
        deadline = time.monotonic() + timeout
        while not predicate():
            if time.monotonic() >= deadline:
                raise TimeoutError((self.demux.mode, bytes(self.demux.visible[-300:])))
            self.demux.feed(self.receive(min(0.1, deadline - time.monotonic())))

    def event(self, timeout=8):
        self.until(lambda: self.demux.events, timeout)
        return self.demux.events.popleft()

    def frame(self, *fields, timeout=8):
        kind, data = self.event(timeout)
        if kind != "frame" or data[: len(fields)] != list(fields):
            raise ValueError((fields, kind, data))
        return data[len(fields) :]

    def begin(self, prompt):
        self.n = secrets.token_hex(6)
        self.demux = ConsoleDemux(self.n.encode(), prompt)
        self.send(STAGE1 + b"\n")
        self.until(lambda: self.demux.ready)
        stage = STAGE2.strip().replace("NONCE", self.n).encode()
        assert max(map(len, stage.splitlines())) < 256
        self.send(stage + b"\nCoPoRt-FB2\n")
        self.frame("R")

    def command(self, fn, *args):
        self.q += 1
        q = str(self.q)
        words = [self.n, q, fn, *map(str, args)]
        if any(not re.fullmatch(r"[A-Za-z0-9_./-]+", w) for w in words):
            raise ValueError(words)
        self.send((" ".join(words) + "\n").encode())
        return q

    def simple(self, fn, *args):
        return self.frame("E", self.command(fn, *args), "0")

    def listing(self, path):
        q = self.command("l", path)
        rows = []
        while True:
            kind, data = self.event()
            if kind == "list":
                rows.append(data)
            elif (kind, data) == ("frame", ["E", q, "0", str(len(rows))]):
                return rows
            else:
                raise ValueError((kind, data))

    def block(self, path, i, size, enc):
        q = self.command("g", path, i, 1, size, enc)
        self.frame("C", q, str(i))
        encoded = bytearray()
        while True:
            kind, data = self.event()
            if kind == "data":
                encoded.extend(data)
                continue
            if kind != "frame" or data[:3] != ["D", q, str(i)]:
                raise ValueError(data)
            raw = base64.b64decode(encoded, validate=True)
            if enc == "gz":
                raw = gzip.decompress(raw)
            if len(raw) != int(data[3]) or hashlib.md5(raw).hexdigest() != data[4]:
                raise ValueError("download integrity")
            return raw

    def put_block(self, path, data, encoded=False):
        wire = base64.b64encode(data) if encoded else data
        q = self.command(
            "b" if encoded else "w", path, len(wire), hashlib.md5(data).hexdigest()
        )
        self.send(wire, payload=True)
        return self.frame("E", q, timeout=13)

    def release(self, watchdog=False):
        if not watchdog:
            self.send((self.n + " Q\n").encode())
        self.frame("Z", timeout=13)
        deadline = self.demux.settle_start + 0.3
        while time.monotonic() < deadline:
            self.demux.feed(self.receive(deadline - time.monotonic()))
        return self.demux.settled()


@contextlib.contextmanager
def serial_port():
    with open(
        os.path.join(tempfile.gettempdir(), "cpfb-serial-A45P861Z.lock"), "a"
    ) as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with exclusive_port() as link:
            yield link


@contextlib.contextmanager
def exclusive_port():
    check = subprocess.run(
        ["lsof", "-t", PORT, PORT.replace("/cu.", "/tty.")],
        capture_output=True,
        check=False,
    )
    if check.stdout or check.stderr or check.returncode != 1:
        raise RuntimeError(f"port ownership check: {check.stdout!r} {check.stderr!r}")
    fd = os.open(PORT, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    try:
        fcntl.ioctl(fd, termios.TIOCEXCL)
        original = termios.tcgetattr(fd)
        try:
            tty.setraw(fd)
            attrs = termios.tcgetattr(fd)
            attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
            termios.tcsetattr(fd, termios.TCSANOW, attrs)
            fcntl.ioctl(fd, IOSSIOSPEED, struct.pack("I", 921600))
            yield Link(fd)
        finally:
            termios.tcsetattr(fd, termios.TCSANOW, original)
    finally:
        os.close(fd)


def smoke():
    with tempfile.TemporaryDirectory(prefix="cpfb-poc-") as work:
        bindir = Path(work)
        shims = (
            {
                "stat": """tag=${2%% %f*}; shift 2; for p do /usr/bin/stat -f "$tag %p %z %m %N" "$p" || exit; done""",
                "md5sum": "md5 -q",
                "sha256sum": "shasum -a 256",
            }
            if platform.system() == "Darwin"
            else {}
        )
        for name, command in shims.items():
            script = bindir / name
            script.write_text("#!/bin/sh\n" + command + "\n")
            script.chmod(0o755)
        master, slave = pty.openpty()
        prompt = b"cpfb$ "
        proc = subprocess.Popen(
            (
                ["/bin/sh", "--noediting", "-i"]
                if platform.system() == "Darwin"
                else ["/bin/sh", "-i"]
            ),
            stdin=slave,
            stdout=slave,
            stderr=slave,
            env=dict(
                os.environ,
                ENV="/dev/null",
                PS1=prompt.decode(),
                PATH=work + ":" + os.environ["PATH"],
            ),
        )
        link = Link(master)
        path = str(bindir / "upload")
        baseline = termios.tcgetattr(slave)
        try:
            buf = b""
            deadline = time.monotonic() + 3
            while not buf.endswith(prompt):
                if time.monotonic() > deadline:
                    raise TimeoutError(buf)
                buf += link.receive(0.1)
            link.begin(prompt)
            data = os.urandom(16384)
            assert len(set(data)) == 256
            link.simple("p", work, path, path + ".ok")
            assert link.put_block(path, data)[0] == "0"
            assert link.simple("h", path) == [hashlib.sha256(data).hexdigest()]
            link.simple("v", path, path + ".ok")
            assert link.block(path + ".ok", 0, 32768, "gz") == data
            assert link.listing(work)
            link.simple("z", path + ".ok")
            visible = link.release()
            assert visible == b"", visible
            assert baseline == termios.tcgetattr(slave)
            print(
                f"PTY PASS: {len(data)} bytes, raw upload, gzip download, listing, SHA-256, stty, quiet prompt"
            )
        finally:
            proc.terminate()
            os.close(master)
            os.close(slave)
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


PROMPT = b"\x1b]133;A\x07# \x1b]133;B\x07"


def shell(link, command, *, status=0):
    marker = secrets.token_hex(8)
    # Split the marker in the echo so only the result can match.
    left, right = marker[:8], marker[8:]
    link.send(
        f" (printf '\\n{left}%s\\n' {right}; {command}; printf '\\n{right}%s\\n' {left}; exit {status})\n".encode()
    )
    raw = bytearray()
    deadline = time.monotonic() + 20
    while PROMPT not in raw.partition((right + left).encode() + b"\r\n")[2]:
        if time.monotonic() >= deadline:
            raise TimeoutError(("shell", bytes(raw[-500:])))
        raw.extend(link.receive(0.1))
    return (
        bytes(raw)
        .split((left + right).encode() + b"\r\n", 1)[1]
        .split(b"\r\n" + (right + left).encode(), 1)[0]
    )


def snapshot(link, status):
    # Capture the parent status before the first printf in shell().
    marker = secrets.token_hex(6)
    link.send(
        f" (r=$?; printf '\\nSN%s\\n' {marker}; echo $r; pwd; env | sort | md5sum; stty -g; exit {status})\n".encode()
    )
    raw = bytearray()
    deadline = time.monotonic() + 5
    header = b"SN" + marker.encode() + b"\r\n"
    while PROMPT not in raw.partition(header)[2]:
        if time.monotonic() > deadline:
            raise TimeoutError(bytes(raw))
        raw.extend(link.receive(0.1))
    return bytes(raw).partition(header)[2].partition(PROMPT)[0].decode().splitlines()


def hardware(link, *, p1_only=False):
    root = "/tmp/cpfb-poc-" + secrets.token_hex(6)
    binary, textfile, target = (root + "/" + x for x in ("random", "text", "upload"))

    def record(key, value):
        print(json.dumps({key: value}, ensure_ascii=False), flush=True)

    started = False

    def stop_logger():
        return shell(
            link,
            f'if test -s {root}/pid; then p=$(cat {root}/pid); echo "pid=$p"; kill "$p"; '
            f'i=0; while kill -0 "$p" 2>/dev/null && test $i -lt 100; do usleep 20000; i=$((i+1)); done; '
            f'kill -0 "$p" 2>/dev/null && echo alive || echo stopped; cat {root}/count; fi',
        ).decode()

    def start_logger():
        nonlocal started
        started = True
        shell(
            link,
            f"(trap 'exit' TERM; k=0; while :; do k=$((k+1)); "
            f'echo "[cpfb-log] seq=$k serial file browser probe" >/dev/console; echo $k >{root}/count; '
            f"usleep 100000; done) </dev/null >/dev/null 2>&1 & echo $! >{root}/pid",
        )

    @contextlib.contextmanager
    def lease():
        link.begin(PROMPT)
        try:
            yield
        finally:
            link.release()

    record(
        "preflight",
        shell(
            link,
            'stty -g; ps -ef | grep -i "[o]ta" | cut -c1-140; ls -d /tmp/cpfb-poc-* 2>/dev/null',
        ).decode(),
    )
    try:
        setup = shell(
            link,
            f"mkdir {root} && head -c 1048576 /dev/urandom >{binary} && "
            f"head -c 400000 /dev/urandom | base64 | awk '{{for (i=0;i<3;i++) print NR,\"INFO\",$0}}' | head -c 1048576 >{textfile}; "
            f"wc -c {binary} {textfile}; gzip -1c {textfile} | wc -c",
        ).decode()
        record("fixtures", setup)
        for status in (0, 42):
            shell(link, ":", status=status)
            before = snapshot(link, status)
            with lease():
                pass
            after = snapshot(link, status)
            record(f"env{status}", [before, after, bytes(link.demux.visible).hex()])
        link.begin(PROMPT)
        begin = time.monotonic()
        visible = link.release(watchdog=True)
        elapsed = time.monotonic() - begin
        record("watchdog", [elapsed, visible.hex(), snapshot(link, 0)])
        start_logger()
        # Continuous raw input separately records each injector line and its sequence.
        stress = []
        with lease():
            (digest16,) = link.simple("f", binary, 16384)
        start = len(link.observed)
        for i in range(50):
            data = os.urandom(16384)
            assert len(set(data)) == 256
            t = time.monotonic()
            with lease():
                rows = link.listing("/etc")
                download = link.block(binary, 0, 16384, "raw")
                assert hashlib.sha256(download).hexdigest() == digest16
                link.simple("p", root, target)
                assert link.put_block(target, data)[0] == "0"
                assert link.simple("h", target) == [hashlib.sha256(data).hexdigest()]
                link.simple("z", target)
            visible = bytes(link.demux.visible)
            logs = re.findall(
                rb"\[cpfb-log\] seq=(\d+) serial file browser probe\r\n", visible
            )
            rest = re.sub(
                rb"\[cpfb-log\] seq=\d+ serial file browser probe\r\n", b"", visible
            )
            # A prompt is legitimate when interleaved console output moved the cursor.
            if logs and rest.endswith(PROMPT):
                rest = rest[: -len(PROMPT)]
            stress.append(
                [
                    len(rows),
                    round(time.monotonic() - t, 4),
                    list(map(int, logs)),
                    rest.hex(),
                ]
            )
            print("round", i + 1, stress[-1], flush=True)
        stop = len(link.observed)
        record("stress", stress)
        wire = bytes(link.observed[start:stop])
        pattern = rb"\[cpfb-log\] seq=(\d+) serial file browser probe\r\n"
        matches = list(re.finditer(pattern, wire))
        record("stress_wire_sequences", [int(m[1]) for m in matches])
        frame_ends = {
            m.end()
            for m in re.finditer(rb"\x1b\]6974;[0-9a-f]+;[^\x07\r\n]*\x07", wire)
        }
        adjacent = [
            int(m[1])
            for m in matches
            if m.start() in frame_ends or wire.startswith(b"\x1b]6974;", m.end())
        ]
        record("frame_adjacent_logs", adjacent)
        with lease():
            for path, runs in [("/etc", 10), ("/usr/bin", 5)]:
                timings = []
                for _ in range(runs):
                    t = time.monotonic()
                    rows = link.listing(path)
                    timings.append(round(1000 * (time.monotonic() - t), 2))
                record("list " + path, [len(rows), timings, statistics.median(timings)])
            if p1_only:
                return
            for file, enc in [(binary, "raw"), (textfile, "gz")]:
                (digest,) = link.simple("f", file, 1048576)
                results = []
                for _ in range(3):
                    retries = 0
                    got = hashlib.sha256()
                    t = time.monotonic()
                    for i in range(32):
                        for attempt in range(5):
                            try:
                                block = link.block(file, i, 32768, enc)
                                break
                            except (ValueError, EOFError, OSError):
                                retries += 1
                                if attempt == 4:
                                    raise
                        got.update(block)
                    results.append(
                        [
                            round(1024 / (time.monotonic() - t), 2),
                            retries,
                            got.hexdigest(),
                            digest,
                        ]
                    )
                    print("download", enc, results[-1], flush=True)
                record("download " + enc, results)
            data = os.urandom(1048576)
            assert len(set(data)) == 256
            for size, encoded in [(16384, False), (4096, False), (16384, True)]:
                results = []
                for _ in range(3):
                    link.simple("p", root, target)
                    retries = 0
                    t = time.monotonic()
                    for i in range(0, len(data), size):
                        for attempt in range(5):
                            if (
                                link.put_block(target, data[i : i + size], encoded)[0]
                                == "0"
                            ):
                                break
                            retries += 1
                        else:
                            break
                    (actual,) = link.simple("h", target)
                    results.append(
                        [
                            round(1024 / (time.monotonic() - t), 2)
                            if actual == hashlib.sha256(data).hexdigest()
                            else 0,
                            retries,
                            actual,
                            hashlib.sha256(data).hexdigest(),
                        ]
                    )
                    print("upload", size, encoded, results[-1], flush=True)
                record(f"upload {size} {encoded}", results)
                if (
                    size == 16384
                    and not encoded
                    and statistics.median(r[0] for r in results) >= 40
                    and all(r[1] / 64 < 0.02 and r[2] == r[3] for r in results)
                ):
                    break
    finally:
        if started:
            record("logger", stop_logger())
        record(
            "cleanup",
            shell(
                link,
                f'rm -rf {root}; for d in /tmp/cpfb-poc-*; do test ! -e "$d" || echo "$d"; done; stty -g',
            ).decode(),
        )
        record("control_etx", link.control_etx)
        ota = re.findall(rb"[^\n]{0,100}\bOTA[^\n]{0,140}", bytes(link.observed))
        record("ota_samples", [x.decode(errors="replace") for x in ota[:4]])


def cancellation(link):
    baseline = shell(link, "stty -g").decode().strip()
    data = os.urandom(2 * 1024 * 1024)
    assert len(set(data)) == 256
    for action in ("download", "upload"):
        for trial in range(1, 4):
            path = "/tmp/cpfb-poc-" + secrets.token_hex(6)
            try:
                if action == "download":
                    assert (
                        shell(
                            link,
                            f"head -c {len(data)} /dev/urandom > {path}; wc -c < {path}",
                        ).strip()
                        == b"2097152"
                    )
                link.begin(PROMPT)
                try:
                    if action == "download":
                        link.block(path, 0, 32768, "raw")
                        q = link.command("g", path, 1, 1, 32768, "raw")
                        link.frame("C", q, "1")
                        start = time.monotonic()
                        while True:
                            kind, fields = link.event()
                            if kind == "frame" and fields[:3] == ["D", q, "1"]:
                                break
                    else:
                        link.simple("p", "/tmp", path)
                        assert link.put_block(path, data[:16384])[0] == "0"
                        q = link.command(
                            "w", path, 16384, hashlib.md5(data[16384:32768]).hexdigest()
                        )
                        link.send(data[16384:20480], payload=True)
                        start = time.monotonic()
                        link.send(bytes(12288), payload=True)
                        link.frame("E", q, "74")
                        link.simple("z", path)
                finally:
                    visible = link.release()
                elapsed = time.monotonic() - start
                after = snapshot(link, 0)[-1]
                if action == "upload":
                    assert (
                        shell(
                            link, 'set -- /tmp/cpfb-poc-*; test ! -e "$1" && echo clean'
                        ).strip()
                        == b"clean"
                    )
            finally:
                residue = shell(
                    link,
                    f'rm -f {path} {path}.c {path}.d; for f in /tmp/cpfb-poc-*; do test ! -e "$f" || echo "$f"; done',
                )
            result = [
                trial,
                round(elapsed, 4),
                after == baseline,
                residue.strip().decode(),
                link.control_etx,
                visible.hex(),
            ]
            print(json.dumps({"cancel " + action: result}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--pty", action="store_true")
    mode.add_argument("--hardware", action="store_true")
    mode.add_argument("--cancel", action="store_true")
    mode.add_argument("--p1", action="store_true")
    args = parser.parse_args()
    if not __debug__:
        parser.error("probe integrity checks require assertions")
    if args.pty:
        smoke()
    else:
        with serial_port() as connection:
            if args.hardware or args.p1:
                hardware(connection, p1_only=args.p1)
            if not args.p1:
                cancellation(connection)
