"""Linux operator terminal only: python3 -I -S scripts/strata-pilot.py --dir DIR --pid PID"""

import argparse
import ctypes
import getpass
import json
import os
import re
import select
import signal
import socket
import stat
import struct
import sys
import termios
import time
import warnings


SOCKET = 'credential.sock'
LIMIT = 8192


def require(condition):
    if not condition:
        raise ValueError('refused')


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def decode(data):
    require(len(data) <= LIMIT)
    return json.loads(data.decode('utf-8'), object_pairs_hook=unique)


def canonical(value):
    # JSON spelling distinguishes booleans, floats and integers even when Python == does not.
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def owned(info, kind, mode):
    require(kind(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == mode)


def wait(peer, pidfd, deadline):
    remaining = deadline - time.monotonic()
    require(remaining > 0)
    ready, _, _ = select.select([peer, pidfd], [], [], remaining)
    require(peer in ready and pidfd not in ready)


def request(peer, pidfd, deadline):
    data = bytearray()
    while b'\n' not in data:
        wait(peer, pidfd, deadline)
        chunk = peer.recv(LIMIT + 1 - len(data))
        require(chunk)
        data.extend(chunk)
    require(data.index(b'\n') == len(data) - 1)
    return decode(data[:-1])


def serve(pid, pidfd, permit, bearer):
    require(1 <= len(bearer) <= 4096 and re.fullmatch(r'[a-zA-Z0-9._~+/-]+=*', bearer))
    deadline = time.monotonic() + remaining_seconds(permit)
    approved = canonical(permit)
    owned(os.stat('.'), stat.S_ISDIR, 0o700)
    with socket.socket(socket.AF_UNIX) as listener:
        previous = os.umask(0o177)
        try:
            listener.bind(SOCKET)  # Never replace an existing socket or file.
        finally:
            os.umask(previous)
        bound = os.lstat(SOCKET)
        try:
            owned(bound, stat.S_ISSOCK, 0o600)
            listener.listen(1)
            print('Ready.', file=sys.stderr, flush=True)
            wait(listener, pidfd, deadline)
            with listener.accept()[0] as peer:
                listener.close()
                credentials = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
                remote_pid, uid, _ = struct.unpack('iII', credentials)
                require((remote_pid, uid) == (pid, os.getuid()))
                received = request(peer, pidfd, min(deadline, time.monotonic() + 5))
                require(canonical(received) == approved and canonical(grant()) == approved)
                require(not select.select([peer, pidfd], [], [], 0)[0])
                peer.settimeout(min(remaining_seconds(permit), deadline - time.monotonic()))
                peer.sendall((bearer + '\n').encode('ascii'))
                wait(peer, pidfd, deadline)
                require(peer.recv(1) == b'')
        finally:
            if os.path.samestat(bound, os.lstat(SOCKET)):
                os.unlink(SOCKET)


def remaining_seconds(permit):
    now = time.time_ns() // 1_000_000
    start, end = permit['issuedAt'], permit['expiresAt']
    require(start <= now < end <= start + 300_000)
    return (end - now) / 1000


def grant():
    fd = os.open('grant.json', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        owned(info, stat.S_ISREG, 0o600)
        require(info.st_nlink == 1 and info.st_size <= 4096)
        data = stream.read(4097)
        require(len(data) == info.st_size)
    raw = data.removesuffix(b'\n')
    p = decode(raw)
    require(list(p) == ('nonce person board home hold base window source origin revision '
                        'operation service region issuedAt expiresAt handle').split())
    require(raw == json.dumps(p, separators=(',', ':')).encode('ascii'))
    for name in ('nonce', 'handle'):
        require(re.fullmatch('[a-f0-9]{32}', p[name]))
    for name in ('person', 'board', 'home', 'hold', 'revision'):
        require(re.fullmatch('[a-zA-Z0-9_.:-]{1,96}', p[name]))
    for name in ('base', 'issuedAt', 'expiresAt'):
        require(type(p[name]) is int and 0 < p[name] < 2**53)
    w = p['window']
    require(list(w) == ['from', 'to'])
    for t in w.values():
        require(type(t) is int and 0 <= t <= 8640000000000000 and t % 60000 == 0)
    require(w['to'] - w['from'] == 900000)
    require(p['source'] == 'https.v1' and p['operation'] == 'event-count.v1')
    require(p['service'] == 'sample' and p['region'] == 'all')
    # Conservative ASCII subset. The server additionally requires exact URL.origin.
    origin = p['origin']
    match = re.fullmatch(r'https://(?:[a-z0-9._-]+|\[[a-f0-9:]+\])(?::([1-9]\d{0,4}))?', origin, re.ASCII)
    require(len(origin) <= 512 and match)
    if match[1]:
        require(int(match[1]) <= 65535 and match[1] != '443')
    remaining_seconds(p)
    return p


def enter(directory):
    require(directory.startswith('/') and len(os.fsencode(directory + '/' + SOCKET)) <= 107)
    os.chdir('/')
    for part in directory[1:].split('/'):
        require(part not in ('', '.', '..'))
        fd = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_PATH)
        try:
            info = os.fstat(fd)
            require(info.st_uid in (0, os.getuid()))
            require(not info.st_mode & 0o022 or (info.st_uid == 0 and info.st_mode & stat.S_ISVTX))
            os.fchdir(fd)
        finally:
            os.close(fd)
    owned(os.stat('.'), stat.S_ISDIR, 0o700)


def read_bearer():
    # Linux canonical input silently truncates long lines at 4095 bytes. Keep
    # signals enabled but let getpass see the whole line before enforcing 4096.
    saved = termios.tcgetattr(0)
    mode = termios.tcgetattr(0)
    mode[3] &= ~(termios.ICANON | termios.ECHO)
    mode[6][termios.VMIN] = 1
    mode[6][termios.VTIME] = 0
    try:
        termios.tcsetattr(0, termios.TCSAFLUSH, mode)
        return getpass.getpass('Bearer: ')
    finally:
        termios.tcsetattr(0, termios.TCSAFLUSH, saved)


def stop(signum, frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False, exit_on_error=False)
    parser.add_argument('--pid', required=True, type=int)
    parser.add_argument('--dir', required=True)
    args, unknown = parser.parse_known_args()
    require(not unknown and args.pid > 0 and os.getuid() == os.geteuid())
    require(all(os.isatty(fd) for fd in (0, 1, 2)) and os.tcgetpgrp(0) == os.getpgrp())
    # PR_SET_DUMPABLE = 0: exclude core dumps and ordinary same-UID ptrace.
    require(ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) == 0)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGTSTP, signal.SIGALRM):
        signal.signal(sig, stop)
    warnings.simplefilter('error', getpass.GetPassWarning)
    pidfd = os.pidfd_open(args.pid)
    try:
        enter(args.dir)
        require(not os.path.lexists('spent') and not os.path.lexists(SOCKET))
        permit = grant()
        signal.setitimer(signal.ITIMER_REAL, remaining_seconds(permit))
        print(json.dumps(permit, separators=(',', ':')))
        require(input(f'Approve one lease to PID {args.pid}? Type yes: ') == 'yes')
        require(not select.select([pidfd], [], [], 0)[0])
        serve(args.pid, pidfd, permit, read_bearer())
    finally:
        os.close(pidfd)


if __name__ == '__main__':
    try:
        main()
    except (Exception, KeyboardInterrupt):
        sys.exit('Pilot stopped or refused.')
