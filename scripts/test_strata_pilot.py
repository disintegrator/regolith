"""Only temporary operator files, synthetic inputs and local UNIX sockets."""

import json
import os
from pathlib import Path
import pty
import select
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest


SCRIPT = Path(__file__).with_name('strata-pilot.py').resolve()
FAKE = b'not-a-credential._~+/=='


def encode(obj):
    return json.dumps(obj, separators=(',', ':')).encode('ascii')


class Pilot(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.socket = self.folder / 'credential.sock'
        self.file = self.folder / 'grant.json'
        now = time.time_ns() // 1_000_000
        self.permit = dict(nonce='a' * 32, person='person', board='board', home='home', hold='hold',
                           base=1, window={'from': 0, 'to': 900000}, source='https.v1',
                           origin='https://example.invalid', revision='r1', operation='event-count.v1',
                           service='sample', region='all', issuedAt=now, expiresAt=now + 60000,
                           handle='b' * 32)
        self.line = encode(self.permit)
        self.file.touch(mode=0o600)
        self.file.write_bytes(self.line + b'\n')
        self.command = [sys.executable, '-I', '-S', str(SCRIPT), '--pid', str(os.getpid()),
                        '--dir', str(self.folder)]

    def launch(self):
        self.output = b''
        self.pid, self.tty = pty.fork()
        if self.pid == 0:
            os.execv(sys.executable, self.command)
        self.pidfd = os.pidfd_open(self.pid)
        self.addCleanup(os.close, self.tty)
        self.addCleanup(os.close, self.pidfd)
        self.addCleanup(self.cleanup)

    def cleanup(self):
        if self.pid:
            os.kill(self.pid, signal.SIGKILL)
            self.finish(success=False)

    def finish(self, success=False):
        self.assertTrue(select.select([self.pidfd], [], [], 2)[0], 'helper failed to exit')
        _, status = os.waitpid(self.pid, 0)
        self.pid = None
        while select.select([self.tty], [], [], 0)[0]:
            try:
                chunk = os.read(self.tty, 8192)
            except OSError:
                break
            if not chunk:
                break
            self.output += chunk
        self.assertNotIn(FAKE, self.output)
        self.assertEqual(status == 0, success, self.output)

    def until(self, prompt):
        deadline = time.monotonic() + 2
        while prompt not in self.output:
            remaining = deadline - time.monotonic()
            self.assertGreater(remaining, 0)
            self.assertTrue(select.select([self.tty], [], [], remaining)[0], prompt)
            self.output += os.read(self.tty, 8192)

    def approve(self, value=FAKE):
        self.launch()
        self.until(b'Type yes: ')
        self.assertIn(self.line, self.output)
        os.write(self.tty, b'yes\n')
        self.until(b'Bearer: ')
        os.write(self.tty, value + b'\n')

    def connect(self):
        self.approve()
        self.until(b'Ready.')
        self.assertEqual(self.socket.stat().st_mode & 0o777, 0o600)
        peer = socket.socket(socket.AF_UNIX)
        self.addCleanup(peer.close)
        peer.settimeout(2)
        peer.connect(str(self.socket))
        return peer

    def lease(self):
        peer = self.connect()
        reordered = encode(dict(reversed(self.permit.items())))
        peer.sendall(reordered[:100])
        peer.sendall(reordered[100:] + b'\n')
        self.assertEqual(peer.recv(4097), FAKE + b'\n')
        self.assertFalse(select.select([peer], [], [], 0)[0])
        return peer

    def test_one_lease(self):
        peer = self.lease()
        with socket.socket(socket.AF_UNIX) as another:
            with self.assertRaises(ConnectionRefusedError):
                another.connect(str(self.socket))
        peer.close()
        self.finish(success=True)
        self.assertEqual(list(self.folder.iterdir()), [self.file])
        self.assertEqual(self.file.read_bytes(), self.line + b'\n')

    def test_interrupt(self):
        peer = self.lease()
        os.kill(self.pid, signal.SIGINT)
        self.assertEqual(peer.recv(1), b'')
        self.finish()
        self.assertFalse(self.socket.exists())

    def test_wrong_process(self):
        self.command[5] = str(os.getppid())
        peer = self.connect()
        self.assertEqual(peer.recv(1), b'')
        self.finish()

    def test_server_exit_revokes_listener(self):
        with subprocess.Popen([sys.executable, '-I', '-S', '-c', 'input()'], stdin=subprocess.PIPE) as server:
            try:
                self.command[5] = str(server.pid)
                self.approve()
                self.until(b'Ready.')
            finally:
                server.kill()
                server.wait(timeout=2)
        self.finish()
        self.assertFalse(self.socket.exists())

    def test_decline(self):
        self.launch()
        self.until(b'Type yes: ')
        os.write(self.tty, b'no\n')
        self.finish()
        self.assertNotIn(b'Bearer:', self.output)

    def test_nonterminal(self):
        result = subprocess.run(self.command, input=b'yes\n' + FAKE + b'\n', capture_output=True, timeout=2)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b'Bearer:', result.stderr)
        self.assertNotIn(FAKE, result.stdout + result.stderr)

    def test_invalid_bearer(self):
        self.approve(FAKE + b' bad')
        self.finish()
        self.assertFalse(self.socket.exists())

    def test_no_silent_terminal_truncation(self):
        self.approve(b'a' * 4097)
        self.finish()
        self.assertFalse(self.socket.exists())

    def test_changed_grant(self):
        peer = self.connect()
        self.file.write_bytes(encode(dict(self.permit, revision='changed')))
        peer.sendall(self.line + b'\n')
        self.assertEqual(peer.recv(1), b'')
        self.finish()

    def test_invalid_requests(self):
        for data in [encode(dict(self.permit, base=True)), encode(dict(self.permit, base=1.0)),
                     encode(dict(self.permit, person='another')), encode(dict(self.permit, extra=0)),
                     self.line.replace(b'{"from":', b'{"from":0,"from":'), b'\xff',
                     self.line + b' ' * (8193 - len(self.line)), self.line + b'\n{}']:
            with self.subTest(size=len(data)):
                peer = self.connect()
                peer.sendall(data + b'\n')
                try:
                    self.assertEqual(peer.recv(1), b'')
                except ConnectionResetError:
                    pass
                self.finish()

    def test_expired(self):
        self.file.write_bytes(encode(dict(self.permit, expiresAt=self.permit['issuedAt'])))
        self.launch()
        self.finish()
        self.assertNotIn(b'Type yes:', self.output)

    def test_wrong_permissions(self):
        self.file.chmod(0o644)
        self.launch()
        self.finish()
        self.assertNotIn(b'Type yes:', self.output)

    def test_existing_socket_path(self):
        self.socket.write_bytes(b'preserve')
        self.launch()
        self.finish()
        self.assertEqual(self.socket.read_bytes(), b'preserve')


if __name__ == '__main__':
    unittest.main()
