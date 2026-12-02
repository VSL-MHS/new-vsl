"""
Loads the per-database "profile" (business_rules.py's BUSINESS_RULES and
schema_relationships.py's CURATED_RELATIONSHIPS) from a JSON file instead
of from hardcoded Python.

WHY THIS EXISTS: business_rules.py/schema_relationships.py used to be the
ONLY copy of this data, written directly as Python objects, all curated
for exactly one business's database (the VSL funnel CRM, PGDATABASE=
vsl_staging). That made "point this app at a different database" require
editing application source to add a new business's rules/relationships -
impossible for anyone without a Python change, and risky even for someone
who could (a typo in application code is a bigger blast radius than a
typo in a data file). Moving the DATA into schema_profiles/*.json and
keeping business_rules.py/schema_relationships.py as the (unchanged)
loader + query API means supporting a new database is now: copy
schema_profiles/vsl_staging.json to schema_profiles/<new_db_name>.json,
replace its business_rules/relationships with that database's own
curated, source-cited facts, done - no Python edited, no redeploy of
application code needed, just the new profile file.

Profile selection: SCHEMA_PROFILE env var if set, else PGDATABASE (the
same env var already required to connect at all - so a new database's
profile is picked up automatically the moment its connection is
configured, no separate setting to remember), else "vsl_staging" (this
project's own original, bundled default - keeps every existing test and
every current deployment's behavior byte-for-byte unchanged when neither
env var is customized).

A PGDATABASE/SCHEMA_PROFILE with no matching profile file is NOT an
error - it runs with zero curated business rules/relationships (an
honest "nothing curated yet for this database" rather than a startup
crash), exactly like this project's own design principle elsewhere (an
invented rule is worse than none - see business_rules.py's docstring).
schema_relationships.py's own naming-convention inference fallback (see
its module docstring) is what fills SOME of that gap automatically;
business rules have no generic equivalent - they must be curated by a
human who can read the connected business's own application code.
"""

import json
import logging
import os
import re
import threading
from pathlib import Path

logger = logging.getLogger("uvicorn")

PROFILE_DIR = Path(__file__).resolve().parent.parent / "schema_profiles"

# Prevents a stray "SCHEMA_PROFILE=../../etc/passwd"-style value (env vars
# are operator-controlled here, not user input, but this costs nothing and
# keeps profile names to the same safe shape a filename should have).
_SAFE_NAME_RE = re.compile(r"^[a-z0-9_-]+$")

_EMPTY_PROFILE = {"business_rules": [], "relationships": [], "allowed_tables": [], "retrieval_bundles": []}

_lock = threading.Lock()
_cache = {}  # {profile_name: (mtime, profile_dict)}


def active_profile_name():
    """SCHEMA_PROFILE if set, else PGDATABASE, else this project's own
    original bundled default - see this module's own docstring for why
    each of these three, in this order."""

    name = os.getenv("SCHEMA_PROFILE") or os.getenv("PGDATABASE") or "vsl_staging"
    name = name.strip().lower()
    return name if _SAFE_NAME_RE.match(name) else "vsl_staging"


def _profile_path(name):
    return PROFILE_DIR / f"{name}.json"


def get_active_profile():
    """Return {"business_rules": [...], "relationships": [...]} (each a
    list of plain dicts, matching schema_profiles/*.json's own shape) for
    the currently-active profile (see active_profile_name()).

    Re-reads the file if its mtime changed since last load (cheap - one
    stat() call - and means editing/adding a profile file takes effect on
    the next schema reload without restarting the process, same
    "structural data, not live row data" staleness tolerance
    db_client.DB_SCHEMA_CACHE_TTL already accepts elsewhere). Returns
    _EMPTY_PROFILE, logged once, for a profile name with no matching file -
    never raises: a missing profile is a "nothing curated yet" fact, not
    an application error (see this module's own docstring).
    """

    name = active_profile_name()
    path = _profile_path(name)

    with _lock:
        try:
            mtime = path.stat().st_mtime
        except OSError:
            if name not in _cache or _cache[name][0] is not None:
                logger.warning(
                    f"No schema profile file found at {path} for PGDATABASE/SCHEMA_PROFILE="
                    f"'{name}' - running with zero curated business rules/relationships for "
                    "this database. Add one by copying schema_profiles/vsl_staging.json and "
                    "replacing its content with this database's own curated, source-cited facts."
                )
                _cache[name] = (None, _EMPTY_PROFILE)
            return _cache[name][1]

        cached = _cache.get(name)
        if cached is not None and cached[0] == mtime:
            return cached[1]

        try:
            with open(path, "r", encoding="utf-8") as handle:
                raw = json.load(handle)
        except (OSError, ValueError) as error:
            logger.warning(f"Could not read schema profile {path}: {error} - using zero rules/relationships")
            _cache[name] = (mtime, _EMPTY_PROFILE)
            return _EMPTY_PROFILE

        profile = {
            "business_rules": raw.get("business_rules", []),
            "relationships": raw.get("relationships", []),
            # Added by a DB security audit: the fail-closed fallback
            # db_client.py's own table allowlist resolution uses when
            # DB_QUERY_ALLOWED_TABLES isn't set in the environment - see
            # db_client._resolve_allowed_tables's own docstring for why
            # "no env var configured" must never mean "every table is
            # exposed." Kept in this same curated, source-grounded JSON
            # file rather than a second config surface, matching how
            # business_rules/relationships already work.
            "allowed_tables": raw.get("allowed_tables", []),
            # Added 2026-09-30: profile-declared table BUNDLES that
            # schema_retrieval._apply_retrieval_bundles pins into a
            # question's schema when the question's intent needs every
            # table a curated recipe spans - see that function's own
            # docstring for the live failure (a recipe shown to Gemini
            # without one of its own required tables) this closes.
            # Optional: a profile without the key behaves exactly as before.
            "retrieval_bundles": raw.get("retrieval_bundles", []),
        }
        _cache[name] = (mtime, profile)
        return profile


def list_available_profiles():
    """Names of every profile file actually present - used by an eventual
    onboarding UI/CLI to show "these databases already have a profile",
    and by scripts/eval_harness.py to know which golden question sets can
    run against a real profile."""

    if not PROFILE_DIR.is_dir():
        return []
    return sorted(path.stem for path in PROFILE_DIR.glob("*.json"))
