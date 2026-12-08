from datrisk import companies, settings


def test_companies_yaml_is_valid():
    rows = companies.load_config(settings.COMPANIES_YAML)
    tickers = {c["ticker"] for c in rows}
    assert {"FWDI", "DFDV", "UPXI", "HSDT"} <= tickers
    assert {c["ticker"] for c in rows if c["cohort"] == "core"} == {"FWDI", "DFDV", "UPXI", "HSDT"}


def test_manual_balance_sheet_entries_have_sources():
    rows = companies.load_config(settings.COMPANIES_YAML)
    manual = [m for c in rows for m in c["manual_balance_sheet"]]
    assert manual, "FWDI related-party loan should be a manual entry"
    assert all(m["source_url"].startswith("https://www.sec.gov/") for m in manual)


def test_lst_pools_name_their_program():
    rows = companies.load_config(settings.COMPANIES_YAML)
    pools = {c["lst"]["symbol"]: c["lst"] for c in rows if c.get("lst") and c["lst"].get("stake_pool")}
    assert set(pools) == {"dfdvSOL", "fwdSOL"}
    assert all(p["stake_pool_program"] for p in pools.values())


def test_validation_reports_problems(tmp_path):
    bad = tmp_path / "companies.yaml"
    bad.write_text(
        "companies:\n"
        "  - {ticker: AAA, entity_id: a, cg_symbol: A.US, name: A, cohort: nope,\n"
        "     balance_sheet: {}, manual_balance_sheet: []}\n"
        "  - {ticker: AAA, entity_id: b, cg_symbol: B.US, name: B, cohort: core,\n"
        "     balance_sheet: {}, manual_balance_sheet: []}\n"
    )
    try:
        companies.load_config(bad)
    except ValueError as e:
        msg = str(e)
    else:
        raise AssertionError("expected ValueError")
    assert "duplicate ticker" in msg
    assert "cohort must be one of" in msg
    assert "balance_sheet missing taxonomy" in msg


def test_manual_crypto_entries_need_a_source(tmp_path):
    import yaml

    from datrisk import companies as comp
    from datrisk import settings

    cfg = yaml.safe_load(settings.COMPANIES_YAML.read_text())
    upxi = next(c for c in cfg["companies"] if c["ticker"] == "UPXI")
    assert all(m["source_url"].startswith("https://www.sec.gov/") for m in upxi["manual_crypto"])
    upxi["manual_crypto"][0]["source_url"] = "http://example.com"
    del upxi["manual_crypto"][1]["note"]
    bad = tmp_path / "companies.yaml"
    bad.write_text(yaml.safe_dump(cfg))
    try:
        comp.load_config(bad)
    except ValueError as e:
        assert "manual_crypto source_url must be an https URL" in str(e)
        assert "manual_crypto entry missing note" in str(e)
    else:
        raise AssertionError("invalid manual_crypto accepted")


def test_balance_sheet_tags_accept_alternatives_and_reject_other_shapes(tmp_path):
    import yaml

    from datrisk import etl

    rows = companies.load_config(settings.COMPANIES_YAML)
    upxi = next(c for c in rows if c["ticker"] == "UPXI")
    groups = etl.tag_groups(upxi["balance_sheet"]["debt_tags"])
    assert ["ConvertibleNotesPayable", "ConvertibleLongTermNotesPayable"] in groups
    assert ["ShortTermBorrowings"] in groups

    cfg = yaml.safe_load(settings.COMPANIES_YAML.read_text())
    next(c for c in cfg["companies"] if c["ticker"] == "UPXI")["balance_sheet"]["debt_tags"] = [
        {"tag": "X"},
        [],
    ]
    bad = tmp_path / "companies.yaml"
    bad.write_text(yaml.safe_dump(cfg))
    try:
        companies.load_config(bad)
    except ValueError as e:
        assert "balance_sheet.debt_tags entries must be a tag or a list of alternative tags" in str(e)
    else:
        raise AssertionError("invalid debt_tags accepted")
