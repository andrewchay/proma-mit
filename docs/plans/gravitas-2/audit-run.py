"""在仓库根目录运行。保留每个子进程的筛选和统计，不收集私有测试日志。"""
import json
import os
import platform
import re
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def command(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def snapshot():
    return dict(commit=command("git", "rev-parse", "HEAD"),
                dirty=bool(command("git", "status", "--porcelain")))


def audit(suite):
    token = str(uuid.uuid4())
    report = dict(suite=suite, started=datetime.now(timezone.utc).isoformat(), before=snapshot(),
                  system=platform.system(), release=platform.release(), arch=platform.machine(),
                  bun=command("bun", "--version"), processes=[])
    proc = subprocess.Popen(["bash", "docs/plans/gravitas-2/" + suite + ".sh"], cwd=ROOT,
                            env=dict(os.environ, GRAVITAS_TEST_MARKER=token, NO_COLOR="1"),
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    current = None
    summary = None
    for line in proc.stdout:
        if line.startswith(token):
            info = json.loads(line[len(token):])
            if "path" in info:
                current = dict(**info, counts={}, failures=[], skipped=[])
                report["processes"].append(current)
            elif current is not None:
                current.update(info)
                current = None
            continue
        print(line, end="", file=sys.stderr)
        match = re.fullmatch(r"测试文件: (\d+)，失败文件: (\d+)", line.strip())
        if match:
            summary = list(map(int, match.groups()))
        if current is None:
            continue
        count = re.fullmatch(r"\s*(\d+) (pass|fail|skip|todo)\s*", line)
        if count:
            current["counts"][count[2]] = int(count[1])
        for label, key in [("(fail) ", "failures"), ("(skip) ", "skipped")]:
            if line.startswith(label):
                current[key].append(re.sub(r" \[[0-9.]+ms\]$", "", line.strip()[len(label):]))
    report.update(exitCode=proc.wait(), after=snapshot(), finished=datetime.now(timezone.utc).isoformat())
    rows = report["processes"]
    files = {row["path"] for row in rows}
    failed = {row["path"] for row in rows if row.get("exitCode") != 0 or row["counts"].get("fail")}
    totals = {k: sum(row["counts"].get(k, 0) for row in rows) for k in ("pass", "fail", "skip", "todo")}
    complete = bool(rows) and summary == [len(files), len(failed)] and all(
        "exitCode" in row and "fail" in row["counts"] and "pass" in row["counts"] for row in rows)
    report.update(files=len(files), failedFiles=sorted(failed), totals=totals, complete=complete,
                  cleanSnapshot=report["before"] == report["after"] and not report["before"]["dirty"])
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return report["exitCode"] or int(not complete or bool(failed))


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] != "review-regression":
        raise SystemExit("请指定 review-regression，标准输出为 JSON，测试日志走标准错误")
    raise SystemExit(audit(sys.argv[1]))
