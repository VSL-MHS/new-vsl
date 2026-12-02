# Regression tests for DB_QUERY_TIMEZONE (services/db_client.py): every
# read-only query connection now sets its own session timezone (default
# Asia/Kolkata) before running anything, so Gemini-generated SQL using
# CURRENT_DATE/CURRENT_TIMESTAMP/EXTRACT/DATE_TRUNC on a timestamptz
# column resolves against this business's own calendar day/hour, not the
# connection's previous plain-UTC default - found live when "which time
# I getting more leads per day" answered in UTC hours instead of IST.
#
# Static source-inspection tests, same style/rationale as
# test_security_hardening.py's own test_execute_readonly_query_sets_the_
# session_to_read_only_before_running_anything - a live assertion against
# a real Postgres session's `SHOW timezone` would need a live DB
# connection this suite deliberately doesn't require for a fast,
# deterministic guarantee like this one.

import inspect

from services import db_client


def test_default_query_timezone_is_asia_kolkata():
    assert db_client.DB_QUERY_TIMEZONE == "Asia/Kolkata"


def test_execute_readonly_query_sets_the_session_timezone_before_running_anything():
    source = inspect.getsource(db_client.execute_readonly_query)
    assert "SET TIME ZONE" in source
    assert "DB_QUERY_TIMEZONE" in source
    # Must run BEFORE the generated SQL, not after - a query that reads
    # CURRENT_DATE/EXTRACT(HOUR FROM ...) needs the timezone already set
    # by the time it runs, not applied too late to matter.
    assert source.index("SET TIME ZONE") < source.index("conn.execute(text(sql))")


def test_estimate_query_plan_rows_also_sets_the_session_timezone():
    # The EXPLAIN-only planning check uses its own separate connection -
    # it must get the same timezone treatment, so a date-filtered query's
    # row estimate is planned consistently with how it will actually run.
    source = inspect.getsource(db_client.estimate_query_plan_rows)
    assert "SET TIME ZONE" in source
    assert "DB_QUERY_TIMEZONE" in source
