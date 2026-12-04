"""Two PTYs bridge the serial port to a real, isolated /bin/sh job-control terminal."""
import argparse
import errno
import json
import fcntl
import os
import pty
from pathlib import Path
import re
import select
import shutil
import sys
import signal
import termios
import threading
import time
import tty

def board_path(directory, missing=()):
    """Use only the selected tools so missing applets cannot leak in from the host."""
    path = Path(directory) / 'bin'
    path.mkdir()
    commands = ('sh stty ls gzip base64 uuencode hexdump od head dd md5sum sha1sum '
                'sha256sum cksum cut sed fold tr cat wc rm mv chmod mktemp mkdir rmdir '
                'awk readlink realpath env sort pwd tail sleep date stat')
    for name in commands.split():
        if name in missing:
            continue
        target = path / name
        if name == 'stat':
            target.write_text("""#!/bin/bash
set -e
flags=()
[[ $1 == -Lc ]] && flags=(-L)
format=$2
format=${format//%f/%Xp}
format=${format//%s/%z}
format=${format//%Y/%m}
format=${format//%n/%N}
format=${format//%a/%Lp}
shift 2
exec /usr/bin/stat "${flags[@]}" -f "$format" "$@"
""")
            target.chmod(0o755)
        elif (source := shutil.which(name)):
            target.symlink_to(source)
        elif sys.platform == 'darwin' and name in ('md5sum', 'sha256sum'):
            command = '/sbin/md5 -q' if name == 'md5sum' else '/usr/bin/shasum -a 256'
            target.write_text('#!/bin/sh\nexec ' + command + ' "$@"\n')
            target.chmod(0o755)
    return str(path)


class ShellDevice:
    def __init__(self, *, directory=None, rate=0, missing=()):
        env = dict(os.environ, PS1='# ', PS2='> ', TERM='xterm')
        if directory:
            env.update(PATH=board_path(directory, missing), HOME=str(directory), HISTFILE='/dev/null')
        self.rate = rate
        self.paused_until = 0
        self.corrupt = 0
        self.corrupted_chunk = False
        self.marker_tail = b''
        self.bootstrap_offset = None
        self.bootstrap_ack = False
        self.inject = False
        self.sequence = 0
        self.master, self.slave = pty.openpty()
        self.path = os.ttyname(self.slave)
        tty.setraw(self.slave)
        self.shell_master, shell_slave = pty.openpty()
        self.pid = os.fork()
        if self.pid == 0:
            os.close(self.master); os.close(self.slave); os.close(self.shell_master)
            os.setsid(); fcntl.ioctl(shell_slave, termios.TIOCSCTTY, 0)
            for fd in (0, 1, 2): os.dup2(shell_slave, fd)
            if shell_slave > 2: os.close(shell_slave)
            if directory: os.chdir(directory)
            shell = '/bin/dash' if directory and os.path.exists('/bin/dash') else '/bin/sh'
            os.execve(shell, ['sh', '-i'], env)
        self.console = shell_slave
        self.termios_before = termios.tcgetattr(self.console)
        for fd in (self.master, self.shell_master): os.set_blocking(fd, False)
        self.captured = bytearray(); self.output = bytearray()
        self.stop = threading.Event(); self.noise = False; self.next_noise = time.monotonic()
        self.thread = threading.Thread(target=self.loop, daemon=True); self.thread.start()
    def loop(self):
        pending = {self.master: bytearray(), self.shell_master: bytearray()}
        next_write = dict.fromkeys(pending, 0)
        while not self.stop.is_set():
            now = time.monotonic()
            if self.inject and now >= self.next_noise:
                self.sequence += 1
                os.write(self.console, f"CPFB-LOG-{self.sequence:06}\n".encode())
                self.next_noise += .1
            readable, writable, _ = select.select(list(pending), [fd for fd in pending if pending[fd] and now >= max(next_write[fd], self.paused_until)], [], .002)
            for source in readable:
                try: data = os.read(source, 65536)
                except OSError as error:
                    if error.errno in (errno.EIO, errno.EAGAIN): continue
                    return
                if source == self.master:
                    self.captured.extend(data); destination = self.shell_master
                    if self.bootstrap_ack: continue  # Withhold Stage 2 until the simulated unplug.
                else:
                    self.output.extend(data); destination = self.master
                    if self.bootstrap_offset is not None and b'\nCoPoRt-FB1\r\n' in self.output[self.bootstrap_offset:]:
                        self.bootstrap_ack = True
                        self.bootstrap_offset = None
                    if self.corrupt:
                        # Marker bytes may straddle any two kernel reads.
                        window = self.marker_tail + data
                        for marker in re.finditer(rb'\x1b\]6974;[a-f0-9]{4};C |@[a-f0-9]{4}@:([A-Za-z0-9+/])', window):
                            if marker.end() <= len(self.marker_tail):
                                continue
                            if marker.group(1) is None:
                                self.corrupted_chunk = False
                            elif self.corrupt and not self.corrupted_chunk:
                                at = marker.end() - len(self.marker_tail) - 1
                                data = data[:at] + b'!' + data[at + 1:]
                                self.corrupt -= 1
                                self.corrupted_chunk = True
                        self.marker_tail = window[-24:]
                pending[destination].extend(data)
            for destination in writable:
                try:
                    limit = max(1, self.rate // 100) if self.rate else 65536
                    n = os.write(destination, pending[destination][:limit]); del pending[destination][:n]
                    if self.rate: next_write[destination] = time.monotonic() + n / self.rate
                except BlockingIOError: pass
                except OSError: return
            if self.noise and time.monotonic() >= self.next_noise:
                pending[self.master].extend(b'[ 123.456] coport-kmsg\r\n'); self.next_noise = time.monotonic()+.05
    def emit(self, data): os.write(self.master, data)
    def unplug(self):
        self.stop.set()
        self.thread.join(timeout=2)
        os.close(self.master)
        self.master = -1

    def reconnect(self):
        previous = self.slave
        self.master, self.slave = pty.openpty()
        if os.ttyname(self.slave) == self.path:
            reserved = (self.master, self.slave)
            self.master, self.slave = pty.openpty()
            for fd in reserved:
                os.close(fd)
        os.close(previous)
        self.path = os.ttyname(self.slave)
        tty.setraw(self.slave)
        os.set_blocking(self.master, False)
        self.stop.clear()
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def close(self):
        self.stop.set(); self.thread.join(timeout=2)
        # Only this synthetic shell's session and its foreground job are signalled.
        try:
            foreground = os.tcgetpgrp(self.shell_master)
            if foreground != os.getpgrp(): os.killpg(foreground, signal.SIGKILL)
        except ProcessLookupError: pass
        except OSError: pass
        try: os.killpg(self.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        for fd in (self.master, self.slave, self.shell_master, self.console):
            if fd >= 0: os.close(fd)
        os.waitpid(self.pid, 0)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('directory', type=Path)
    parser.add_argument('--rate', type=int, default=0)
    parser.add_argument('--missing', default='')
    args = parser.parse_args()
    board = ShellDevice(directory=args.directory, rate=args.rate, missing=args.missing.split(','))
    try:
        print(json.dumps({'path': board.path}), flush=True)
        for line in sys.stdin:
            request = json.loads(line)
            op = request['op']
            if op == 'noise':
                board.next_noise = time.monotonic()
                board.inject = request['on']
            elif op == 'emit':
                board.emit(request['text'].encode())
            elif op == 'pause':
                board.paused_until = time.monotonic() + request['seconds']
            elif op == 'corrupt':
                board.corrupt = request['count']
            elif op == 'hold-bootstrap':
                board.bootstrap_offset = len(board.output)
            elif op == 'disconnect':
                board.unplug()
            elif op == 'reconnect':
                board.bootstrap_ack = False
                board.reconnect()
            elif op == 'stop-tail':
                pgid = os.tcgetpgrp(board.shell_master)
                assert pgid > 0 and pgid not in (board.pid, os.getpgrp())
                os.killpg(pgid, signal.SIGTERM)
            elif op in ('remove', 'restore'):
                for name in request['tools']:
                    assert name.isalnum()
                    source = args.directory / 'bin' / name
                    backup = args.directory / (name + '.disabled')
                    if op == 'remove' and source.exists():
                        source.rename(backup)
                    elif op == 'restore' and backup.exists():
                        backup.rename(source)
            elif op == 'wire':
                print(json.dumps({'hex': board.captured[request['offset']:].hex()}), flush=True)
                continue
            elif op != 'status':
                raise ValueError(op)
            print(json.dumps({'writes': len(board.captured), 'seq': board.sequence,
                              'interrupts': board.captured.count(3),
                              'path': board.path, 'restored': termios.tcgetattr(board.console) == board.termios_before,
                              'bootstrapAck': board.bootstrap_ack, 'prefix': board.captured[:32].hex(), 'remaining': board.corrupt}), flush=True)
    finally:
        board.close()


if __name__ == '__main__':
    main()
