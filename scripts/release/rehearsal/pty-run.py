#!/usr/bin/env python3
# FB-98 rehearsal, inside the container: runs a command on a pseudo terminal and answers its
# questions. Usage: pty-run.py <answers, comma separated, e.g. y,y> <command...>
# Every output line that ends with "[y/N] " is a question; the next answer is typed in.
import os, pty, re, select, sys, time

answers = [a for a in sys.argv[1].split(",") if a != ""]
argv = sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
buf = b""
asked = 0
deadline = time.time() + 900
status = None
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 1.0)
    if r:
        try:
            data = os.read(fd, 4096)
        except OSError:
            data = b""
        if not data:
            break
        sys.stdout.buffer.write(data)
        sys.stdout.flush()
        buf += data
        # readline redraws the line with escape sequences after the prompt: look at the text only
        plain = re.sub(rb"\x1b\[[0-9;?]*[A-Za-z]", b"", buf)
        if plain.rstrip(b" ").endswith(b"[y/N]"):
            answer = answers[asked] if asked < len(answers) else "n"
            asked += 1
            os.write(fd, (answer + "\n").encode())
            buf = b""
_, status = os.waitpid(pid, 0)
code = os.waitstatus_to_exitcode(status)
print(f"\n[pty-run] questions answered: {asked}, exit {code}")
sys.exit(code)
