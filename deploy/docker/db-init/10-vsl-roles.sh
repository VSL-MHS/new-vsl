#!/bin/sh
# Runs once, when the database volume is first created.
# Creates the app login (same name as on the old database host) and the VSL database it owns.
set -e
psql -v ON_ERROR_STOP=1 --username postgres <<SQL
CREATE ROLE vsl_app LOGIN PASSWORD '${VSL_APP_PASSWORD}';
CREATE DATABASE vsl_funnel OWNER vsl_app;
SQL
