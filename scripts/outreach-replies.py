"""Private reply queue for confirmed Instagram outreach."""
import argparse
import csv
import json
import os
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / "workspace" / "outreach"
STATUSES = ("Reply needed", "Review thread", "Waiting for seller", "Declined", "Retail welcome", "Delivery blocked")
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--handle")
parser.add_argument("--status", choices=STATUSES)
parser.add_argument("--summary")
args = parser.parse_args()
if any((args.handle, args.status, args.summary)) and not all((args.handle, args.status, args.summary)):
    parser.error("Supply handle, status and summary together")
os.umask(0o077)
WORK.mkdir(parents=True, exist_ok=True)
now = datetime.now(timezone.utc).isoformat(timespec="seconds")
contacts = set()
for tracker in (ROOT.parent / "outputs").glob("boutique-outreach-*.csv"):
    with tracker.open(encoding="utf-8-sig", newline="") as stream:
        contacts.update(row["Instagram handle"].lower() for row in csv.DictReader(stream)
                        if row["First DM"].startswith("Sent"))
journal = WORK / "recommendations.jsonl"
if journal.exists():
    for line in journal.read_text().splitlines():
        record = json.loads(line)
        if record.get("dm") == "submitted":
            contacts.add(record["handle"].lower())
db = sqlite3.connect(WORK / "responses.sqlite3", timeout=15)
with db:
    db.execute("CREATE TABLE IF NOT EXISTS contacts(handle TEXT PRIMARY KEY, checked TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS observations(id INTEGER PRIMARY KEY, handle TEXT, observed TEXT, status TEXT, summary TEXT)")
    db.executemany("INSERT OR IGNORE INTO contacts(handle) VALUES (?)",
                   [(h,) for h in contacts if re.fullmatch(r"[a-z0-9._]{1,30}",h)])
    if args.handle:
        handle = args.handle.lower().lstrip("@")
        if not db.execute("SELECT 1 FROM contacts WHERE handle=?", (handle,)).fetchone():
            parser.error("Handle has no confirmed campaign send")
        latest = db.execute("SELECT status,summary FROM observations WHERE handle=? ORDER BY id DESC LIMIT 1",(handle,)).fetchone()
        if latest != (args.status,args.summary):
            db.execute("INSERT INTO observations(handle,observed,status,summary) VALUES (?,?,?,?)",
                       (handle,now,args.status,args.summary))
        db.execute("UPDATE contacts SET checked=? WHERE handle=?",(now,handle))
    rows = db.execute("""SELECT c.handle,COALESCE(o.status,'Unchecked'),COALESCE(o.summary,''),COALESCE(c.checked,'')
        FROM contacts c LEFT JOIN observations o ON o.id=(SELECT MAX(id) FROM observations WHERE handle=c.handle)
        ORDER BY c.handle""").fetchall()
    lines = ["# Instagram outreach replies", "", f"Updated {now} · {len(rows)} contacted accounts", ""]
    for status in (*STATUSES,"Unchecked"):
        group = [row for row in rows if row[1] == status]
        lines += [f"## {status} ({len(group)})", ""]
        for handle, _, summary, checked in group:
            lines.append(f"- [@{handle}](https://www.instagram.com/{handle}/)"+(f" — {summary} · checked {checked}" if checked else ""))
        lines.append("")
    report = WORK / "reply-queue.md"
    temporary = report.with_suffix(f".{os.getpid()}.tmp")
    temporary.write_text("\n".join(lines))
    temporary.replace(report)
print(f"{len(rows)} contacts; {sum(row[1]=='Reply needed' for row in rows)} need a reply; {sum(row[1]=='Unchecked' for row in rows)} unchecked.")
