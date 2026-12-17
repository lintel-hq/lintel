"""Regression tests for migration checksum verification, upgrade safety, atomicity, concurrency, and Docker runtime (BE-L2)."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest

import db.pg as pg
from scripts.verify_migration_checksums import (
    compute_file_checksum,
    verify_database,
    verify_manifest,
)

CLI_SCRIPT = pg.ROOT / 'scripts/verify_migration_checksums.py'


def _copy_migrations_and_manifest(
    src_migrations: Path,
    src_manifest: Path,
    dest_root: Path,
) -> tuple[Path, Path]:
    mig_dir = dest_root / 'migrations'
    mig_dir.mkdir(parents=True, exist_ok=True)
    for f in sorted(src_migrations.glob('[0-9][0-9][0-9]_*.sql')):
        (mig_dir / f.name).write_bytes(f.read_bytes())
    man_path = dest_root / 'schema_migrations.json'
    man_path.write_bytes(src_manifest.read_bytes())
    return mig_dir, man_path


def _add_migration_to_manifest(manifest_path: Path, migration_file: Path) -> str:
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    digest = compute_file_checksum(migration_file)
    manifest['migrations'][migration_file.name] = {
        'version': migration_file.name[:3],
        'name': migration_file.name,
        'sha256': digest,
        'bytes': len(migration_file.read_bytes()),
    }
    manifest['total_migrations'] = len(manifest['migrations'])
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    return digest


def _run_cli(args: list[str], env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    run_env = os.environ.copy()
    if env is not None:
        run_env.update(env)
    return subprocess.run(
        [sys.executable, str(CLI_SCRIPT), *args],
        text=True,
        capture_output=True,
        env=run_env,
        cwd=str(pg.ROOT),
        timeout=60,
    )


class MigrationChecksumTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = pg.ROOT
        cls.migrations_dir = cls.root / 'db/migrations'
        cls.manifest_path = cls.root / 'db/schema_migrations.json'
        cls.committed_count = len(pg.load_migration_files(cls.migrations_dir))

    def _require_container(self):
        if not os.environ.get('LINTEL_TEST_CONTAINER'):
            self.skipTest('LINTEL_TEST_CONTAINER not configured')

    def _create_scratch_db(self, name: str):
        pg.sql(f'DROP DATABASE IF EXISTS {name};', 'postgres')
        pg.sql(f'CREATE DATABASE {name};', 'postgres')

    def _drop_scratch_db(self, name: str):
        pg.sql(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            f"WHERE datname = '{name}' AND pid <> pg_backend_pid();",
            'postgres',
        )
        pg.sql(f'DROP DATABASE IF EXISTS {name};', 'postgres')

    # ------------------------------------------------------------------
    # Manifest-only & CLI agreement tests (run with or without container)
    # ------------------------------------------------------------------

    def test_01_manifest_matches_committed_migrations_and_cli_manifest_only(self):
        """Committed migrations match manifest and manifest-only CLI succeeds even if DB env vars are unset or set."""
        res = verify_manifest(self.manifest_path, self.migrations_dir)
        self.assertEqual(res['total_files'], self.committed_count)
        self.assertEqual(len(res['verified']), self.committed_count)
        self.assertEqual(res['mismatches'], [])
        self.assertEqual(res['renamed'], [])
        self.assertEqual(res['missing_in_manifest'], [])
        self.assertEqual(res['missing_on_disk'], [])
        self.assertEqual(res['invalid_entries'], [])
        self.assertEqual(res['status'], 'passed')

        # Manifest-only CLI must NOT attempt database verification unless --check-db or --database is passed
        proc_json = _run_cli(['--json'])
        self.assertEqual(proc_json.returncode, 0, proc_json.stderr)
        payload = json.loads(proc_json.stdout)
        self.assertEqual(payload['overall_status'], 'passed')
        self.assertNotIn('database_verification', payload)

        proc_text = _run_cli([])
        self.assertEqual(proc_text.returncode, 0, proc_text.stderr)
        self.assertIn('Result: PASSED', proc_text.stdout)
        self.assertNotIn('Database verification status:', proc_text.stdout)

    def test_02_manifest_detects_modified_missing_renamed_and_unexpected(self):
        """Manifest verification and CLI detect modified, missing, renamed, and unexpected migrations."""
        # Modified migration
        with tempfile.TemporaryDirectory() as tmp:
            mig_dir, man_path = _copy_migrations_and_manifest(self.migrations_dir, self.manifest_path, Path(tmp))
            target = mig_dir / '003_tenancy.sql'
            target.write_text(target.read_text(encoding='utf-8') + '\n-- TAMPERED\n', encoding='utf-8')

            res = verify_manifest(man_path, mig_dir)
            self.assertEqual(res['status'], 'failed')
            self.assertEqual([m['file'] for m in res['mismatches']], ['003_tenancy.sql'])

            cli_json = _run_cli(['--manifest', str(man_path), '--migrations', str(mig_dir), '--json'])
            self.assertNotEqual(cli_json.returncode, 0)
            self.assertEqual(json.loads(cli_json.stdout)['overall_status'], 'failed')
            cli_text = _run_cli(['--manifest', str(man_path), '--migrations', str(mig_dir)])
            self.assertNotEqual(cli_text.returncode, 0)
            self.assertIn('Result: FAILED', cli_text.stdout)

        # Missing migration (delete last migration so chain stays contiguous, manifest still expects it)
        with tempfile.TemporaryDirectory() as tmp:
            mig_dir, man_path = _copy_migrations_and_manifest(self.migrations_dir, self.manifest_path, Path(tmp))
            last_file = sorted(mig_dir.glob('[0-9][0-9][0-9]_*.sql'))[-1]
            last_file.unlink()
            res = verify_manifest(man_path, mig_dir)
            self.assertEqual(res['status'], 'failed')
            self.assertEqual(res['missing_on_disk'], [last_file.name])

        # Renamed migration (same version and content, changed filename)
        with tempfile.TemporaryDirectory() as tmp:
            mig_dir, man_path = _copy_migrations_and_manifest(self.migrations_dir, self.manifest_path, Path(tmp))
            orig = mig_dir / '002_spaces.sql'
            orig.rename(mig_dir / '002_spaces_renamed.sql')
            res = verify_manifest(man_path, mig_dir)
            self.assertEqual(res['status'], 'failed')
            self.assertEqual(len(res['renamed']), 1)
            self.assertEqual(res['renamed'][0]['manifest_name'], '002_spaces.sql')
            self.assertEqual(res['renamed'][0]['disk_name'], '002_spaces_renamed.sql')

        # Unexpected unmanifested migration (contiguous next number, not in manifest)
        with tempfile.TemporaryDirectory() as tmp:
            mig_dir, man_path = _copy_migrations_and_manifest(self.migrations_dir, self.manifest_path, Path(tmp))
            next_num = f'{self.committed_count + 1:03d}'
            (mig_dir / f'{next_num}_unmanifested.sql').write_text('BEGIN;\nSELECT 1;\nCOMMIT;\n', encoding='utf-8')
            res = verify_manifest(man_path, mig_dir)
            self.assertEqual(res['status'], 'failed')
            self.assertEqual(res['missing_in_manifest'], [f'{next_num}_unmanifested.sql'])

        # Unexpected non-numbered SQL file (mid-sequence injection)
        with tempfile.TemporaryDirectory() as tmp:
            mig_dir, man_path = _copy_migrations_and_manifest(self.migrations_dir, self.manifest_path, Path(tmp))
            (mig_dir / '015a_injected.sql').write_text('SELECT 1;\n', encoding='utf-8')
            with self.assertRaises(ValueError):
                pg.load_migration_files(mig_dir)
            cli_json = _run_cli(['--manifest', str(man_path), '--migrations', str(mig_dir), '--json'])
            self.assertNotEqual(cli_json.returncode, 0)
            self.assertEqual(json.loads(cli_json.stdout)['overall_status'], 'failed')

    def test_03_docker_runtime_files_do_not_skip_existing_databases(self):
        """Dockerfile includes manifest & verifier and docker/migrate.sh verifies both fresh and existing DBs."""
        dockerfile = (self.root / 'Dockerfile').read_text(encoding='utf-8')
        self.assertIn('db/schema_migrations.json', dockerfile)
        self.assertIn('scripts/verify_migration_checksums.py', dockerfile)

        migrate_sh = (self.root / 'docker/migrate.sh').read_text(encoding='utf-8')
        self.assertIn('python3 db/cli.py migrate', migrate_sh)
        self.assertIn('python3 scripts/verify_migration_checksums.py --check-db', migrate_sh)
        self.assertNotIn('"migrate": "skipped"', migrate_sh)
        self.assertNotIn('\r\n', (self.root / 'docker/migrate.sh').read_bytes().decode('utf-8'))

    # ------------------------------------------------------------------
    # Live PostgreSQL 16 tests (isolated scratch databases)
    # ------------------------------------------------------------------

    def test_04_fresh_installation_and_repeated_execution(self):
        """Fresh installation records all checksums as applied, preserves 32 public tables, and is idempotent."""
        self._require_container()
        test_db = 'lintel_test_chksum_fresh'
        self._create_scratch_db(test_db)
        try:
            first = pg.migrate(test_db)
            self.assertEqual(len(first['applied']), self.committed_count)
            self.assertEqual(first['baselined'], [])

            count = int(pg.sql('SELECT count(*) FROM lintel_meta.schema_migrations;', test_db))
            self.assertEqual(count, self.committed_count)

            public_tables = int(pg.sql("SELECT count(*) FROM pg_tables WHERE schemaname='public';", test_db))
            self.assertEqual(public_tables, 32)

            sources = pg.sql('SELECT DISTINCT source FROM lintel_meta.schema_migrations;', test_db).splitlines()
            self.assertEqual(sources, ['applied'])

            # CLI --check-db agrees in both JSON and text with exit code 0
            cli_json = _run_cli(['--check-db', '--database', test_db, '--json'])
            self.assertEqual(cli_json.returncode, 0, cli_json.stdout + cli_json.stderr)
            payload = json.loads(cli_json.stdout)
            self.assertEqual(payload['overall_status'], 'passed')
            self.assertEqual(payload['database_verification']['status'], 'passed')
            self.assertEqual(len(payload['database_verification']['verified']), self.committed_count)
            self.assertEqual(payload['database_verification']['pending'], [])

            cli_text = _run_cli(['--check-db', '--database', test_db])
            self.assertEqual(cli_text.returncode, 0, cli_text.stdout + cli_text.stderr)
            self.assertIn('Database verification status: PASSED', cli_text.stdout)
            self.assertIn('Result: PASSED', cli_text.stdout)

            # Repeated execution is a verified no-op
            second = pg.migrate(test_db)
            self.assertEqual(second['applied'], [])
            self.assertEqual(second['baselined'], [])
            self.assertEqual(len(second['verified']), self.committed_count)
        finally:
            self._drop_scratch_db(test_db)

    def test_05_safe_legacy_baseline_028_and_026_upgrade(self):
        """Verified legacy 028 and 026 databases baseline safely as baselined_legacy without data loss."""
        self._require_container()

        # Case 1: Legacy 028 database with seeded data and no lintel_meta
        all_files = pg.load_migration_files(self.migrations_dir)
        post_028 = [f.name for f in all_files[28:]]
        db_028 = 'lintel_test_chksum_legacy028'
        self._create_scratch_db(db_028)
        try:
            for f in all_files[:28]:
                pg.sql(f.read_text(encoding='utf-8'), db_028)
            pg.seed('001_core1205', db_028)
            props_before = int(pg.sql('SELECT count(*) FROM property;', db_028))
            self.assertGreater(props_before, 0)

            summary = pg.migrate(db_028)
            self.assertEqual(len(summary['baselined']), 28)
            self.assertEqual(summary['applied'], post_028)

            sources = set(pg.sql('SELECT source FROM lintel_meta.schema_migrations;', db_028).splitlines())
            expected_sources = {'baselined_legacy', 'applied'} if post_028 else {'baselined_legacy'}
            self.assertEqual(sources, expected_sources)
            self.assertEqual(int(pg.sql('SELECT count(*) FROM property;', db_028)), props_before)
            self.assertEqual(int(pg.sql("SELECT count(*) FROM pg_tables WHERE schemaname='public';", db_028)), 32)
        finally:
            self._drop_scratch_db(db_028)

        # Case 2: Legacy 026 database upgrades cleanly -> 001..026 baselined_legacy, 027..latest applied
        post_026 = [f.name for f in all_files[26:]]
        db_026 = 'lintel_test_chksum_legacy026'
        self._create_scratch_db(db_026)
        try:
            for f in all_files[:26]:
                pg.sql(f.read_text(encoding='utf-8'), db_026)

            summary = pg.migrate(db_026)
            self.assertEqual(len(summary['baselined']), 26)
            self.assertEqual(summary['applied'], post_026)
            legacy_cnt = int(pg.sql("SELECT count(*) FROM lintel_meta.schema_migrations WHERE source='baselined_legacy';", db_026))
            applied_cnt = int(pg.sql("SELECT count(*) FROM lintel_meta.schema_migrations WHERE source='applied';", db_026))
            self.assertEqual(legacy_cnt, 26)
            self.assertEqual(applied_cnt, len(post_026))
            self.assertEqual(int(pg.sql("SELECT count(*) FROM pg_tables WHERE schemaname='public';", db_026)), 32)
        finally:
            self._drop_scratch_db(db_026)

    def test_06_ambiguous_and_partial_legacy_databases_rejected(self):
        """Partially migrated or ambiguous pre-checksum databases are rejected without creating metadata."""
        self._require_container()
        files = pg.load_migration_files(self.migrations_dir)

        cases = [
            ('lintel_test_chksum_part003', 3, None),
            ('lintel_test_chksum_part025', 25, None),
            ('lintel_test_chksum_part027', 27, None),
            ('lintel_test_chksum_extra_tbl', 28, 'CREATE TABLE public.unexpected_stray_table (id int primary key);'),
        ]
        for db_name, apply_upto, extra_sql in cases:
            with self.subTest(db=db_name, upto=apply_upto):
                self._create_scratch_db(db_name)
                try:
                    for f in files[:apply_upto]:
                        pg.sql(f.read_text(encoding='utf-8'), db_name)
                    if extra_sql:
                        pg.sql(extra_sql, db_name)

                    with self.assertRaises(ValueError) as ctx:
                        pg.migrate(db_name)
                    self.assertIn('Refusing to baseline existing database', str(ctx.exception))

                    meta_exists = int(pg.sql(
                        "SELECT count(*) FROM information_schema.tables "
                        "WHERE table_schema='lintel_meta' AND table_name='schema_migrations';",
                        db_name,
                    ))
                    self.assertEqual(meta_exists, 0)
                finally:
                    self._drop_scratch_db(db_name)

    def test_07_tampered_renamed_unexpected_and_invalid_db_metadata(self):
        """Runner and CLI reject modified, renamed, unexpected, uninitialized, and corrupted DB metadata."""
        self._require_container()
        test_db = 'lintel_test_chksum_meta_err'
        self._create_scratch_db(test_db)
        try:
            # 1. Uninitialized DB (no lintel_meta yet) -> CLI --check-db exits nonzero with status=uninitialized
            cli_uninit = _run_cli(['--check-db', '--database', test_db, '--json'])
            self.assertNotEqual(cli_uninit.returncode, 0)
            uninit_payload = json.loads(cli_uninit.stdout)
            self.assertEqual(uninit_payload['overall_status'], 'uninitialized')
            self.assertEqual(uninit_payload['database_verification']['status'], 'uninitialized')

            # Migrate cleanly
            pg.migrate(test_db)

            # 2. Tampered recorded checksum
            pg.sql(
                "UPDATE lintel_meta.schema_migrations "
                "SET checksum = '0000000000000000000000000000000000000000000000000000000000000000' "
                "WHERE version = '002';",
                test_db,
            )
            with self.assertRaises(ValueError) as ctx:
                pg.migrate(test_db)
            self.assertIn('Migration checksum mismatch for 002_spaces.sql', str(ctx.exception))
            cli_tamper = _run_cli(['--check-db', '--database', test_db, '--json'])
            self.assertNotEqual(cli_tamper.returncode, 0)
            self.assertEqual(json.loads(cli_tamper.stdout)['overall_status'], 'failed')

            # Restore 002 checksum
            hash_002 = compute_file_checksum(self.migrations_dir / '002_spaces.sql')
            pg.sql(f"UPDATE lintel_meta.schema_migrations SET checksum = '{hash_002}' WHERE version = '002';", test_db)

            # 3. Renamed migration in DB history
            pg.sql("UPDATE lintel_meta.schema_migrations SET name = '002_wrong_name.sql' WHERE version = '002';", test_db)
            with self.assertRaises(ValueError) as ctx:
                pg.migrate(test_db)
            self.assertIn('Migration filename mismatch for version 002', str(ctx.exception))
            db_res = verify_database(test_db, self.migrations_dir)
            self.assertEqual(db_res['status'], 'failed')
            self.assertEqual(len(db_res['renamed']), 1)
            pg.sql("UPDATE lintel_meta.schema_migrations SET name = '002_spaces.sql' WHERE version = '002';", test_db)

            # 4. Unexpected recorded migration in DB (version 099 not on disk)
            pg.sql(
                "INSERT INTO lintel_meta.schema_migrations (version, name, checksum, source) "
                "VALUES ('099', '099_ghost.sql', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'applied');",
                test_db,
            )
            with self.assertRaises(ValueError) as ctx:
                pg.migrate(test_db)
            self.assertIn('Unexpected recorded migration', str(ctx.exception))
            cli_unexp = _run_cli(['--check-db', '--database', test_db, '--json'])
            self.assertNotEqual(cli_unexp.returncode, 0)
            unexp_payload = json.loads(cli_unexp.stdout)
            self.assertEqual(unexp_payload['overall_status'], 'failed')
            self.assertEqual(len(unexp_payload['database_verification']['unexpected_recorded']), 1)
            pg.sql("DELETE FROM lintel_meta.schema_migrations WHERE version = '099';", test_db)

            # 5. Gap in recorded history (missing 005)
            row_005 = pg.sql("SELECT name || '|' || checksum || '|' || source FROM lintel_meta.schema_migrations WHERE version = '005';", test_db)
            pg.sql("DELETE FROM lintel_meta.schema_migrations WHERE version = '005';", test_db)
            with self.assertRaises(ValueError) as ctx:
                pg.migrate(test_db)
            self.assertIn('gaps or out-of-order', str(ctx.exception))
            db_gap = verify_database(test_db, self.migrations_dir)
            self.assertEqual(db_gap['status'], 'failed')
            name_005, hash_005, src_005 = row_005.split('|')
            pg.sql(
                f"INSERT INTO lintel_meta.schema_migrations (version, name, checksum, source) "
                f"VALUES ('005', '{name_005}', '{hash_005}', '{src_005}');",
                test_db,
            )

            # 6. Empty metadata table on non-empty DB -> rejected as uninitialized
            pg.sql('DELETE FROM lintel_meta.schema_migrations;', test_db)
            with self.assertRaises(ValueError) as ctx:
                pg.migrate(test_db)
            self.assertIn('Uninitialized migration metadata', str(ctx.exception))
            cli_empty = _run_cli(['--check-db', '--database', test_db, '--json'])
            self.assertNotEqual(cli_empty.returncode, 0)
            self.assertEqual(json.loads(cli_empty.stdout)['overall_status'], 'uninitialized')
        finally:
            self._drop_scratch_db(test_db)

    def test_08_failed_migration_rolls_back_atomically_and_recovers(self):
        """A failing migration rolls back both its DDL and checksum recording atomically, allowing clean recovery."""
        self._require_container()
        test_db = 'lintel_test_chksum_atomic'
        self._create_scratch_db(test_db)
        try:
            pg.migrate(test_db)

            with tempfile.TemporaryDirectory() as tmp:
                mig_dir, man_path = _copy_migrations_and_manifest(self.migrations_dir, self.manifest_path, Path(tmp))
                next_ver = f'{self.committed_count + 1:03d}'
                failing_file = mig_dir / f'{next_ver}_failing_atomic.sql'
                failing_file.write_text(
                    'BEGIN;\n'
                    'CREATE TABLE lintel_meta.atomic_probe (id int primary key);\n'
                    'INSERT INTO lintel_meta.atomic_probe VALUES (1);\n'
                    'SELECT 1 / 0;\n'
                    'COMMIT;\n',
                    encoding='utf-8',
                )
                _add_migration_to_manifest(man_path, failing_file)

                with self.assertRaises(RuntimeError):
                    pg.migrate(test_db, migrations_dir=mig_dir, manifest_path=man_path)

                # Neither the DDL table nor the migration history row may exist
                probe_exists = int(pg.sql(
                    "SELECT count(*) FROM information_schema.tables "
                    "WHERE table_schema='lintel_meta' AND table_name='atomic_probe';",
                    test_db,
                ))
                self.assertEqual(probe_exists, 0)
                rec_exists = int(pg.sql(
                    f"SELECT count(*) FROM lintel_meta.schema_migrations WHERE version = '{next_ver}';",
                    test_db,
                ))
                self.assertEqual(rec_exists, 0)

                # Recovery: fix the pending migration and re-run -> succeeds cleanly
                failing_file.write_text(
                    'BEGIN;\n'
                    'CREATE TABLE lintel_meta.atomic_probe (id int primary key);\n'
                    'INSERT INTO lintel_meta.atomic_probe VALUES (1);\n'
                    'COMMIT;\n',
                    encoding='utf-8',
                )
                _add_migration_to_manifest(man_path, failing_file)

                recovered = pg.migrate(test_db, migrations_dir=mig_dir, manifest_path=man_path)
                self.assertEqual(recovered['applied'], [failing_file.name])
                self.assertEqual(int(pg.sql('SELECT count(*) FROM lintel_meta.atomic_probe;', test_db)), 1)
                self.assertEqual(int(pg.sql('SELECT count(*) FROM lintel_meta.schema_migrations;', test_db)), self.committed_count + 1)
        finally:
            self._drop_scratch_db(test_db)

    def test_09_future_migration_discovery_pending_status_and_application(self):
        """Real migration runner discovers and applies a temporary future migration without hardcoded count."""
        self._require_container()
        test_db = 'lintel_test_chksum_future'
        self._create_scratch_db(test_db)
        try:
            pg.migrate(test_db)

            with tempfile.TemporaryDirectory() as tmp:
                mig_dir, man_path = _copy_migrations_and_manifest(self.migrations_dir, self.manifest_path, Path(tmp))
                next_ver = f'{self.committed_count + 1:03d}'
                future_file = mig_dir / f'{next_ver}_future_marker.sql'
                # Unwrapped SQL (no BEGIN/COMMIT) also tests automatic transaction wrapping
                future_file.write_text(
                    'CREATE OR REPLACE FUNCTION lintel_meta.future_marker() RETURNS integer '
                    'LANGUAGE sql IMMUTABLE AS $$ SELECT 29; $$;',
                    encoding='utf-8',
                )
                _add_migration_to_manifest(man_path, future_file)

                # Before applying: CLI distinguishes pending migrations from fully verified DB
                cli_pending = _run_cli([
                    '--manifest', str(man_path),
                    '--migrations', str(mig_dir),
                    '--check-db', '--database', test_db,
                    '--json',
                ])
                self.assertNotEqual(cli_pending.returncode, 0)
                pending_payload = json.loads(cli_pending.stdout)
                self.assertEqual(pending_payload['overall_status'], 'pending')
                self.assertEqual(pending_payload['database_verification']['status'], 'pending')
                self.assertEqual(pending_payload['database_verification']['pending'], [future_file.name])

                cli_pending_text = _run_cli([
                    '--manifest', str(man_path),
                    '--migrations', str(mig_dir),
                    '--check-db', '--database', test_db,
                ])
                self.assertNotEqual(cli_pending_text.returncode, 0)
                self.assertIn('Database verification status: PENDING', cli_pending_text.stdout)
                self.assertIn('Result: PENDING', cli_pending_text.stdout)

                # Run actual pg.migrate() against temporary migrations + manifest
                res = pg.migrate(test_db, migrations_dir=mig_dir, manifest_path=man_path)
                self.assertEqual(res['applied'], [future_file.name])
                self.assertEqual(len(res['verified']), self.committed_count)

                self.assertEqual(int(pg.sql('SELECT lintel_meta.future_marker();', test_db)), 29)
                self.assertEqual(int(pg.sql('SELECT count(*) FROM lintel_meta.schema_migrations;', test_db)), self.committed_count + 1)
                self.assertEqual(int(pg.sql("SELECT count(*) FROM pg_tables WHERE schemaname='public';", test_db)), 32)
                src = pg.sql(f"SELECT source FROM lintel_meta.schema_migrations WHERE version='{next_ver}';", test_db)
                self.assertEqual(src, 'applied')

                # After applying: CLI agrees status=passed and exit code 0
                cli_ok = _run_cli([
                    '--manifest', str(man_path),
                    '--migrations', str(mig_dir),
                    '--check-db', '--database', test_db,
                    '--json',
                ])
                self.assertEqual(cli_ok.returncode, 0, cli_ok.stdout + cli_ok.stderr)
                self.assertEqual(json.loads(cli_ok.stdout)['overall_status'], 'passed')
        finally:
            self._drop_scratch_db(test_db)

    def test_10_concurrent_migration_execution_is_serialized_safely(self):
        """Concurrent migrate() callers serialize on PostgreSQL advisory lock without duplicate execution."""
        self._require_container()
        test_db = 'lintel_test_chksum_concur'
        self._create_scratch_db(test_db)
        try:
            barrier = threading.Barrier(2)

            def _worker():
                barrier.wait(timeout=10)
                return pg.migrate(test_db)

            with ThreadPoolExecutor(max_workers=2) as pool:
                fut1 = pool.submit(_worker)
                fut2 = pool.submit(_worker)
                r1 = fut1.result(timeout=120)
                r2 = fut2.result(timeout=120)

            applied_counts = sorted([len(r1['applied']), len(r2['applied'])])
            self.assertEqual(applied_counts, [0, self.committed_count])
            self.assertEqual(int(pg.sql('SELECT count(*) FROM lintel_meta.schema_migrations;', test_db)), self.committed_count)
            self.assertEqual(int(pg.sql("SELECT count(*) FROM pg_tables WHERE schemaname='public';", test_db)), 32)

            # Verify lock contention: holding advisory lock blocks migrate() until released
            started = threading.Event()
            finished = threading.Event()

            def _delayed_migrate():
                started.set()
                pg.migrate(test_db)
                finished.set()

            with pg._acquire_migration_lock(test_db):
                t = threading.Thread(target=_delayed_migrate)
                t.start()
                started.wait(timeout=5)
                time.sleep(0.5)
                self.assertFalse(finished.is_set(), 'migrate() must wait while advisory lock is held')
            t.join(timeout=30)
            self.assertTrue(finished.is_set(), 'migrate() must finish after advisory lock is released')
        finally:
            self._drop_scratch_db(test_db)


if __name__ == '__main__':
    unittest.main()
