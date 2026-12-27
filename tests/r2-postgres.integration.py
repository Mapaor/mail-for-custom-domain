"""Run real SQL tests in a disposable loopback-only cluster, never application DBs.

Requires locally installed PostgreSQL 17+ binaries on PATH. No dependencies,
credentials, NEON_DATABASE_URL, DATABASE_URL, or existing database are used.
"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json
import os
import shutil
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
BIN = {name: shutil.which(name) for name in ("initdb", "pg_ctl", "psql")}
if not all(BIN.values()):
    raise SystemExit("PostgreSQL 17+ initdb, pg_ctl and psql must be on PATH")
ENV = {key: value for key, value in os.environ.items() if not key.upper().startswith("PG")}


def run(args, **kwargs):
    result = subprocess.run(args, env=ENV, capture_output=True, text=True, timeout=40, **kwargs)
    if result.returncode:
        raise RuntimeError(result.stderr or result.stdout or "Local PostgreSQL command failed")
    return result.stdout.strip()


with tempfile.TemporaryDirectory(prefix="mail-r2-postgres-") as directory:
    data = str(Path(directory) / "data")
    log = str(Path(directory) / "postgres.log")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = str(listener.getsockname()[1])
    started = False
    try:
        run([BIN["initdb"], "-D", data, "-A", "trust", "--no-locale", "-E", "UTF8", "-U", "r2_test"])
        # On Windows a daemon can inherit PIPE handles despite -l, leaving
        # communicate() waiting for EOF after pg_ctl exits. Use a real file.
        with (Path(directory) / "control.log").open("w") as control_log:
            subprocess.run([BIN["pg_ctl"], "-D", data, "-l", log, "-w", "-t", "15", "-o", f"-h 127.0.0.1 -p {port}", "start"],
                           env=ENV, stdout=control_log, stderr=subprocess.STDOUT, timeout=20, check=True)
        started = True
        psql = [BIN["psql"], "-X", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", port, "-U", "r2_test", "-d", "postgres", "-q", "-t", "-A"]
        run(psql, input='CREATE ROLE authenticated; CREATE SCHEMA neon_auth; CREATE TABLE neon_auth."user"(id uuid PRIMARY KEY); CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;')
        run(psql + ["-f", str(ROOT / "database-setup.sql")])
        print("PASS: full schema applied in disposable local PostgreSQL")
        run(psql + ["-f", str(ROOT / "database-setup.sql")])
        print("PASS: schema is rerunnable")
        print(run(psql + ["-f", str(ROOT / "tests" / "fixtures" / "r2-upload-lifecycle.sql")]))
        query = "SELECT public.mail_r2_reserve('33333333-3333-4333-8333-333333333333','race.txt','text/plain',0,repeat('a',64),'preview-v1','https://mail-preview.vercel.app');"
        with ThreadPoolExecutor(max_workers=12) as executor:
            results = list(executor.map(lambda _: json.loads(run(psql + ["-c", query])), range(48)))
        assert sum("error" not in row for row in results) == 40, "Concurrent reservations exceeded quota"
        assert sum(row.get("error") == "capacity" for row in results) == 8
        print("PASS: 48 concurrent SQL reservations admit exactly 40")
        record = next(row for row in results if "error" not in row)
        object_id = record["id"]
        run(psql + ["-c", f"SELECT public.mail_r2_issue('33333333-3333-4333-8333-333333333333','{object_id}',repeat('b',64));"])
        admission_query = f"SELECT public.mail_r2_admit('{object_id}',repeat('b',64),'text/plain','preview-v1','https://mail-preview.vercel.app');"
        with ThreadPoolExecutor(max_workers=8) as executor:
            grants = list(executor.map(lambda _: json.loads(run(psql + ["-c", admission_query])), range(16)))
        assert sum("admission_id" in grant for grant in grants) == 1, "Admission was reusable"
        assert sum(grant.get("error") == "unavailable" for grant in grants) == 15
        print("PASS: 16 concurrent SQL admissions return exactly one write grant")
        assert run(psql + ["-c", "SELECT has_table_privilege('authenticated','public.mail_r2_uploads','SELECT') OR has_table_privilege('authenticated','public.mail_r2_audits','SELECT');"]) == "f"
        print("PASS: private upload/audit tables are not exposed to authenticated role")
    finally:
        if started or (Path(data) / "postmaster.pid").exists():
            with (Path(directory) / "stop.log").open("w") as stop_log:
                subprocess.run([BIN["pg_ctl"], "-D", data, "-w", "-t", "15", "-m", "immediate", "stop"],
                               env=ENV, stdout=stop_log, stderr=subprocess.STDOUT, timeout=20, check=False)
