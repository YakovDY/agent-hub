#!/usr/bin/env python3
"""Drive claude as an SDK host would: stream-json in/out kept open.
usage: drive.py <workdir> <log-prefix> <linger-seconds> <prompt> [<prompt2> ...]
Sends prompt 1, waits for its `result`, sends further prompts after each result,
then lingers (stdin open) to see whether background completion wakes the session."""
import json, os, subprocess, sys, threading, time, select
wd, prefix, linger = sys.argv[1], sys.argv[2], float(sys.argv[3]); prompts = sys.argv[4:]
env = dict(os.environ, FB54_LOG=f"{wd}/{prefix}.hooks.jsonl")
p = subprocess.Popen(["claude","-p","--model","haiku","--input-format","stream-json","--output-format","stream-json","--verbose","--include-hook-events"],
    cwd=wd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
out = open(f"{wd}/{prefix}.stream.jsonl","w"); t0=time.time()
def send(t):
    p.stdin.write(json.dumps({"type":"user","message":{"role":"user","content":t}})+"\n"); p.stdin.flush()
send(prompts.pop(0)); results=0; last=time.time()
while True:
    r,_,_ = select.select([p.stdout],[],[],1.0)
    if r:
        l = p.stdout.readline()
        if not l: break
        d=json.loads(l); d["_t"]=round(time.time()-t0,1); out.write(json.dumps(d)+"\n"); out.flush(); last=time.time()
        if d.get("type")=="result":
            results+=1; print(f"[{d['_t']}s] result #{results}: {str(d.get('result'))[:80]}", flush=True)
            if prompts: send(prompts.pop(0))
    elif time.time()-last>linger and not prompts: break
    if p.poll() is not None and not r: break
print("exit?", p.poll()); p.stdin.close()
try: p.wait(10)
except Exception: p.terminate()
print("exit code", p.poll(), "t", round(time.time()-t0,1))
