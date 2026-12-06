import pytest

from datrisk import migrate, settings


def test_migration_files_are_contiguous_and_named():
    found = migrate.discover(settings.MIGRATIONS_DIR)
    assert found[0].version == "001"
    assert all(m.sql.strip() for m in found)


def test_discover_rejects_gaps_and_bad_names(tmp_path):
    (tmp_path / "001_a.sql").write_text("select 1;")
    (tmp_path / "003_c.sql").write_text("select 1;")
    with pytest.raises(ValueError, match="contiguous"):
        migrate.discover(tmp_path)
    (tmp_path / "003_c.sql").unlink()
    (tmp_path / "2_b.sql").write_text("select 1;")
    with pytest.raises(ValueError, match="bad migration file name"):
        migrate.discover(tmp_path)


def test_migrations_do_not_create_credentials():
    sql = "\n".join(m.sql.lower() for m in migrate.discover(settings.MIGRATIONS_DIR))
    assert "password" not in sql
