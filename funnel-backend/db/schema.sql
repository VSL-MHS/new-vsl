-- GENERATED from admin-backend/migrations/0000_baseline.sql by scripts/schema-baseline.mjs (2026-11-26).
-- Do not edit here — change the schema with a numbered migration in admin-backend/migrations/.

CREATE SCHEMA IF NOT EXISTS chat_memory;

CREATE TABLE chat_memory.chat_messages (
    id bigint NOT NULL,
    session_id text NOT NULL,
    role text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE chat_memory.chat_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE chat_memory.chat_messages_id_seq OWNED BY chat_memory.chat_messages.id;

CREATE TABLE chat_memory.chat_summaries (
    id bigint NOT NULL,
    session_id text NOT NULL,
    summary text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE chat_memory.chat_summaries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE chat_memory.chat_summaries_id_seq OWNED BY chat_memory.chat_summaries.id;

CREATE TABLE public.adfarmer_backups (
    day date NOT NULL,
    key text NOT NULL,
    value jsonb NOT NULL,
    saved_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.adfarmer_docs (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.af_ad_leads (
    id integer NOT NULL,
    iso date,
    date_text text,
    time_text text,
    month text,
    name text,
    phone text,
    amount numeric,
    paid boolean,
    failed boolean,
    conv_iso date,
    utm_term text,
    ad_number text,
    consulted boolean,
    converted boolean,
    duplicate boolean,
    lead_status text,
    utm_content text,
    order_status text,
    utm_campaign text,
    consultation text,
    conversion_date text
);

CREATE SEQUENCE public.af_ad_leads_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.af_ad_leads_id_seq OWNED BY public.af_ad_leads.id;

CREATE TABLE public.af_ads (
    id text NOT NULL,
    number text,
    ad_name text,
    format text,
    status text,
    utm_url text,
    adset_id text,
    campaign_id text,
    concept text,
    headline text,
    media_type text,
    backfilled boolean,
    creative_id text,
    source_ad_id text,
    utm_content text,
    description text,
    duplicate_of jsonb,
    primary_text text,
    is_testimonial boolean,
    testimonial_version text,
    notes text,
    created_at timestamp with time zone
);

CREATE TABLE public.af_adsets (
    id text NOT NULL,
    number text,
    name text,
    type text,
    campaign_id text,
    historical_ad_range jsonb,
    created_at timestamp with time zone
);

CREATE TABLE public.af_campaigns (
    id text NOT NULL,
    number text,
    name text,
    type text,
    created_at timestamp with time zone
);

CREATE TABLE public.af_conversion_rows (
    id integer NOT NULL,
    iso date,
    name text,
    coach text,
    phone text,
    setter text,
    source text,
    in_leads boolean
);

CREATE SEQUENCE public.af_conversion_rows_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.af_conversion_rows_id_seq OWNED BY public.af_conversion_rows.id;

CREATE TABLE public.af_spend_ads (
    ad_number text NOT NULL,
    meta_ad_id text,
    body text,
    created text,
    creative_id text,
    status text,
    thumb text,
    title text,
    video_id text
);

CREATE TABLE public.af_spend_adsets (
    adset_number text NOT NULL,
    meta_adset_id text,
    goal text,
    daily numeric,
    destination text,
    lifetime numeric,
    status text
);

CREATE TABLE public.af_spend_rows (
    id integer NOT NULL,
    iso date,
    src text,
    meta_ad_id text,
    reach numeric,
    spend numeric,
    ad_name text,
    clicks numeric,
    date_end date,
    results numeric,
    ad_number text,
    delivery text,
    adset_name text,
    date_start date,
    adset_number text,
    impressions numeric
);

CREATE SEQUENCE public.af_spend_rows_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.af_spend_rows_id_seq OWNED BY public.af_spend_rows.id;

CREATE TABLE public.agent_hc_log (
    id bigint NOT NULL,
    lead_phone text NOT NULL,
    appt_at timestamp with time zone NOT NULL,
    status text NOT NULL,
    coach_id integer,
    priority integer,
    score numeric,
    reason text DEFAULT ''::text NOT NULL,
    setter_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.agent_hc_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.agent_hc_log_id_seq OWNED BY public.agent_hc_log.id;

CREATE TABLE public.api_keys (
    id integer NOT NULL,
    name text NOT NULL,
    key_hash text NOT NULL,
    key_hint text NOT NULL,
    created_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone
);

CREATE SEQUENCE public.api_keys_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.api_keys_id_seq OWNED BY public.api_keys.id;

CREATE TABLE public.appt_change_requests (
    id bigint NOT NULL,
    lead_phone text NOT NULL,
    setter_id integer NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    appt_at timestamp with time zone,
    status text DEFAULT 'pending'::text NOT NULL,
    decided_by_id integer,
    decided_by_name text DEFAULT ''::text NOT NULL,
    decided_at timestamp with time zone,
    used_at timestamp with time zone,
    used_note_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.appt_change_requests_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.appt_change_requests_id_seq OWNED BY public.appt_change_requests.id;

CREATE TABLE public.audit_logs (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    user_id integer,
    user_name text DEFAULT ''::text NOT NULL,
    user_role text DEFAULT ''::text NOT NULL,
    action text NOT NULL,
    category text DEFAULT 'other'::text NOT NULL,
    module text DEFAULT ''::text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    target text DEFAULT ''::text NOT NULL,
    ok boolean DEFAULT true NOT NULL,
    method text,
    path text,
    status integer,
    ip text,
    user_agent text,
    details jsonb
);

CREATE SEQUENCE public.audit_logs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.audit_logs_id_seq OWNED BY public.audit_logs.id;

CREATE TABLE public.batches (
    code text NOT NULL,
    name text NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    seats integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'Upcoming'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    start_time time without time zone,
    end_time time without time zone,
    CONSTRAINT batches_dates_ck CHECK ((end_date >= start_date))
);

CREATE TABLE public.call_notes (
    id integer NOT NULL,
    lead_phone text NOT NULL,
    caller_id integer,
    batch_code text,
    lead_type text,
    category text,
    online_booking text,
    pay_status text,
    call_status text,
    sugar_level text,
    age text,
    gender text,
    l1_detox text,
    professional text,
    location text,
    appt_dt timestamp with time zone,
    appt_status text,
    consult_status text,
    remarks text,
    outcome text,
    follow_up_at timestamp with time zone,
    interested text,
    lead_tag text,
    created_at timestamp with time zone DEFAULT now(),
    confirm_range text,
    confirm_registered_as text,
    this_value_for text,
    patient_age text,
    hba1c text,
    medicine text,
    webinar_attended text,
    available_for_webinar text,
    next_batch_joining text,
    outcome_subtag text,
    decline_reason text,
    unreachable_reason text,
    call_id integer,
    offline_booking text,
    CONSTRAINT call_notes_outcome_ck CHECK ((outcome = ANY (ARRAY['completed'::text, 'follow_up'::text, 'not_interested'::text, 'not_picked'::text, 'incomplete'::text, 'auto_paused'::text])))
);

CREATE SEQUENCE public.call_notes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.call_notes_id_seq OWNED BY public.call_notes.id;

CREATE TABLE public.calls (
    id integer NOT NULL,
    lead_phone text NOT NULL,
    caller_id integer,
    provider text,
    provider_call_id text,
    agent_ext text,
    direction text DEFAULT 'outbound'::text,
    status text DEFAULT 'initiated'::text NOT NULL,
    agent_ringing_at timestamp with time zone,
    agent_answered_at timestamp with time zone,
    customer_ringing_at timestamp with time zone,
    customer_answered_at timestamp with time zone,
    hangup_at timestamp with time zone,
    duration_secs integer,
    recording_url text,
    form_deadline_ms bigint,
    note_id integer,
    last_event_type text,
    error text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    provider_hangup_id text,
    recording_s3_key text,
    recording_s3_tries smallint DEFAULT 0 NOT NULL,
    recording_s3_tried_at timestamp with time zone
);

CREATE SEQUENCE public.calls_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.calls_id_seq OWNED BY public.calls.id;

CREATE TABLE public.chat_members (
    room_id bigint NOT NULL,
    user_id integer NOT NULL,
    is_admin boolean DEFAULT false NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    last_read_id bigint DEFAULT 0 NOT NULL
);

CREATE TABLE public.chat_messages (
    id bigint NOT NULL,
    room_id bigint NOT NULL,
    sender_id integer,
    kind text DEFAULT 'text'::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.chat_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.chat_messages_id_seq OWNED BY public.chat_messages.id;

CREATE TABLE public.chat_rooms (
    id bigint NOT NULL,
    kind text NOT NULL,
    name text,
    direct_key text,
    created_by integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_msg_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_rooms_kind_check CHECK ((kind = ANY (ARRAY['direct'::text, 'group'::text])))
);

CREATE SEQUENCE public.chat_rooms_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.chat_rooms_id_seq OWNED BY public.chat_rooms.id;

CREATE TABLE public.goal_targets (
    month text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_by integer,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.guide_clicks (
    id bigint NOT NULL,
    visitor_id text NOT NULL,
    clicked_at timestamp with time zone DEFAULT now() NOT NULL,
    code text NOT NULL,
    page text NOT NULL,
    ad_number text,
    utm_content text,
    fresh boolean DEFAULT true NOT NULL
);

CREATE SEQUENCE public.guide_clicks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.guide_clicks_id_seq OWNED BY public.guide_clicks.id;

CREATE TABLE public.hc_moves (
    id bigint NOT NULL,
    batch_id text NOT NULL,
    lead_phone text NOT NULL,
    lead_name text DEFAULT ''::text NOT NULL,
    from_coach_id integer,
    to_coach_id integer,
    moved_by_id integer,
    moved_by_name text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    prev_assigned_at timestamp with time zone,
    undone_at timestamp with time zone
);

CREATE SEQUENCE public.hc_moves_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.hc_moves_id_seq OWNED BY public.hc_moves.id;

CREATE TABLE public.hc_sends (
    lead_phone text NOT NULL,
    appt_at timestamp with time zone NOT NULL,
    sent_by integer,
    sent_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.lead_arrivals (
    id bigint NOT NULL,
    phone text NOT NULL,
    arrived_at timestamp with time zone DEFAULT now() NOT NULL,
    funnel text,
    utm_source text,
    utm_medium text,
    utm_campaign text,
    utm_content text,
    utm_term text,
    fbclid text,
    gclid text,
    landing_page_url text,
    visitor_id text,
    orig_landing_page_url text,
    orig_funnel text,
    funnel_moved_from text,
    funnel_moved_at timestamp with time zone
);

CREATE SEQUENCE public.lead_arrivals_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.lead_arrivals_id_seq OWNED BY public.lead_arrivals.id;

CREATE TABLE public.lead_assignments (
    id integer NOT NULL,
    lead_phone text NOT NULL,
    caller_id integer,
    kind text,
    created_at timestamp with time zone DEFAULT now()
);

CREATE SEQUENCE public.lead_assignments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.lead_assignments_id_seq OWNED BY public.lead_assignments.id;

CREATE TABLE public.lead_claim_requests (
    id bigint NOT NULL,
    lead_phone text NOT NULL,
    setter_id integer NOT NULL,
    from_user_id integer,
    note jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    result text DEFAULT ''::text NOT NULL,
    decided_by_id integer,
    decided_by_name text DEFAULT ''::text NOT NULL,
    decided_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    kind text DEFAULT 'form'::text NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    moved_notes jsonb
);

CREATE SEQUENCE public.lead_claim_requests_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.lead_claim_requests_id_seq OWNED BY public.lead_claim_requests.id;

CREATE TABLE public.lead_repeats (
    id bigint NOT NULL,
    phone text NOT NULL,
    arrival_id bigint NOT NULL,
    arrived_at timestamp with time zone NOT NULL,
    visit_no integer,
    lead_state text NOT NULL,
    action text NOT NULL,
    dry_run boolean DEFAULT false NOT NULL,
    prev_setter_id integer,
    reason text DEFAULT ''::text NOT NULL,
    assigned_to integer,
    assigned_by integer,
    assigned_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.lead_repeats_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.lead_repeats_id_seq OWNED BY public.lead_repeats.id;

CREATE TABLE public.lead_uploads (
    id bigint NOT NULL,
    file_name text NOT NULL,
    mime text,
    size_bytes integer NOT NULL,
    content bytea NOT NULL,
    status text DEFAULT 'received'::text NOT NULL,
    total_rows integer,
    imported_rows integer,
    note text,
    uploaded_by integer,
    uploaded_by_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    funnel text
);

CREATE SEQUENCE public.lead_uploads_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.lead_uploads_id_seq OWNED BY public.lead_uploads.id;

CREATE TABLE public.leads (
    phone text NOT NULL,
    name text NOT NULL,
    registered_at timestamp with time zone DEFAULT now() NOT NULL,
    watch_percent integer DEFAULT 0 NOT NULL,
    hit_25 boolean DEFAULT false NOT NULL,
    hit_8min boolean DEFAULT false NOT NULL,
    hit_15min boolean DEFAULT false NOT NULL,
    finished boolean DEFAULT false NOT NULL,
    form2_submitted boolean DEFAULT false NOT NULL,
    slot_date date,
    slot_time text,
    slot_status text,
    paid boolean DEFAULT false NOT NULL,
    paid_at timestamp with time zone,
    needs_wa text,
    wa_sent_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    rzp_order_id text,
    rzp_payment_id text,
    refunded_at timestamp with time zone,
    payment_phone text,
    payment_status text,
    wa_payment text,
    wa_1h_sent boolean DEFAULT false NOT NULL,
    hc_status text,
    hc_data jsonb,
    source text,
    source_detail text,
    funnel text DEFAULT 'paid'::text NOT NULL,
    converted boolean DEFAULT false NOT NULL,
    lead_alert_sent boolean DEFAULT false NOT NULL,
    email text,
    utm_source text,
    utm_medium text,
    utm_campaign text,
    utm_content text,
    utm_term text,
    fbclid text,
    gclid text,
    landing_page_url text,
    assigned_user_id integer,
    assigned_at timestamp with time zone,
    last_note_outcome text,
    last_note_at timestamp with time zone,
    completed_at timestamp with time zone,
    follow_up_at timestamp with time zone,
    lead_tag text,
    last_note_interested text,
    batch_code text,
    next_batch_parked boolean DEFAULT false,
    next_batch_parked_at timestamp with time zone,
    pinned_at timestamp with time zone,
    fbp text,
    fbc text,
    application_event_id text,
    time_on_page_seconds integer,
    last_note_outcome_subtag text,
    client_ip text,
    client_user_agent text,
    hc_user_id integer,
    hc_assigned_at timestamp with time zone,
    appt_at timestamp with time zone,
    appt_round integer DEFAULT 1 NOT NULL,
    appt_history jsonb DEFAULT '[]'::jsonb NOT NULL,
    orig_landing_page_url text,
    orig_funnel text,
    funnel_moved_from text,
    funnel_moved_at timestamp with time zone
);

CREATE TABLE public.media (
    id integer NOT NULL,
    kind text,
    mimetype text DEFAULT 'application/octet-stream'::text NOT NULL,
    data bytea,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    s3_key text
);

CREATE SEQUENCE public.media_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.media_id_seq OWNED BY public.media.id;

CREATE TABLE public.meet_accounts (
    user_id integer NOT NULL,
    google_email text NOT NULL,
    checked_at timestamp with time zone,
    updated_by text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.meet_links (
    id bigint NOT NULL,
    lead_phone text NOT NULL,
    coach_id integer,
    google_email text NOT NULL,
    space_name text NOT NULL,
    meeting_uri text NOT NULL,
    meeting_code text DEFAULT ''::text NOT NULL,
    auto_record boolean DEFAULT false NOT NULL,
    own boolean DEFAULT false NOT NULL,
    created_by integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.meet_links_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.meet_links_id_seq OWNED BY public.meet_links.id;

CREATE TABLE public.meet_recordings (
    id bigint NOT NULL,
    recording_name text NOT NULL,
    conference_name text NOT NULL,
    space_name text DEFAULT ''::text NOT NULL,
    coach_id integer,
    google_email text DEFAULT ''::text NOT NULL,
    lead_phone text,
    match_kind text,
    participants jsonb DEFAULT '[]'::jsonb NOT NULL,
    start_at timestamp with time zone,
    end_at timestamp with time zone,
    drive_file_id text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'processing'::text NOT NULL,
    s3_key text,
    size bigint,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.meet_recordings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.meet_recordings_id_seq OWNED BY public.meet_recordings.id;

CREATE TABLE public.meta_ad_daily (
    ad_id text NOT NULL,
    day date NOT NULL,
    ad_name text,
    adset_id text,
    adset_name text,
    campaign_id text,
    campaign_name text,
    spend numeric DEFAULT 0,
    impressions bigint DEFAULT 0,
    clicks bigint DEFAULT 0,
    reach bigint DEFAULT 0,
    updated_at timestamp with time zone DEFAULT now(),
    link_clicks bigint DEFAULT 0,
    landing_page_views bigint DEFAULT 0,
    video_3s bigint DEFAULT 0,
    video_thruplay bigint DEFAULT 0,
    video_views_3s bigint,
    video_p25 bigint,
    video_p50 bigint,
    video_p75 bigint,
    video_p100 bigint,
    conversations bigint,
    purchases bigint,
    purchase_value numeric
);

CREATE TABLE public.meta_ads (
    ad_id text NOT NULL,
    campaign_id text,
    adset_id text,
    data jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.meta_adsets (
    adset_id text NOT NULL,
    campaign_id text,
    data jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.oauth_clients (
    client_id text NOT NULL,
    client_name text,
    redirect_uris text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.oauth_tokens (
    token_hash text NOT NULL,
    kind text NOT NULL,
    api_key_id integer NOT NULL,
    client_id text,
    refresh_hash text,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.pay_support_messages (
    id bigint NOT NULL,
    request_id bigint NOT NULL,
    sender text NOT NULL,
    sender_id integer,
    sender_name text DEFAULT ''::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    kind text DEFAULT 'msg'::text NOT NULL,
    v_status text,
    v_decided_by text DEFAULT ''::text NOT NULL,
    v_decided_at timestamp with time zone
);

CREATE SEQUENCE public.pay_support_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.pay_support_messages_id_seq OWNED BY public.pay_support_messages.id;

CREATE TABLE public.pay_support_requests (
    id bigint NOT NULL,
    lead_phone text NOT NULL,
    lead_name text DEFAULT ''::text NOT NULL,
    coach_id integer,
    coach_name text DEFAULT ''::text NOT NULL,
    emi_provider text DEFAULT ''::text NOT NULL,
    paid_amount text DEFAULT ''::text NOT NULL,
    payment_date text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    decided_by text DEFAULT ''::text NOT NULL,
    decided_at timestamp with time zone,
    handler_id integer,
    handler_name text DEFAULT ''::text NOT NULL,
    live_at timestamp with time zone,
    closed_at timestamp with time zone,
    team_unread integer DEFAULT 0 NOT NULL,
    coach_unread integer DEFAULT 0 NOT NULL,
    last_msg_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.pay_support_requests_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.pay_support_requests_id_seq OWNED BY public.pay_support_requests.id;

CREATE TABLE public.payments (
    id integer NOT NULL,
    payment_id text NOT NULL,
    order_id text,
    phone text,
    name text,
    amount numeric DEFAULT 0 NOT NULL,
    currency text DEFAULT 'INR'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.payments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.payments_id_seq OWNED BY public.payments.id;

CREATE TABLE public.pennovate_orders (
    sheet_row integer NOT NULL,
    phone text NOT NULL,
    purchased_at timestamp with time zone NOT NULL,
    name text,
    amount text,
    status text,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.push_subscriptions (
    id bigint NOT NULL,
    user_id integer NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    origin text DEFAULT ''::text NOT NULL,
    ua text DEFAULT ''::text NOT NULL,
    fail_count integer DEFAULT 0 NOT NULL,
    last_ok_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.push_subscriptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.push_subscriptions_id_seq OWNED BY public.push_subscriptions.id;

CREATE TABLE public.queries (
    id bigint NOT NULL,
    author_id integer,
    author_name text DEFAULT ''::text NOT NULL,
    author_role text DEFAULT ''::text NOT NULL,
    subject text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    resolved_at timestamp with time zone,
    resolved_by text DEFAULT ''::text NOT NULL,
    closed_at timestamp with time zone,
    closed_by text DEFAULT ''::text NOT NULL,
    last_msg_at timestamp with time zone DEFAULT now() NOT NULL,
    dev_unread integer DEFAULT 0 NOT NULL,
    user_unread integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.queries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.queries_id_seq OWNED BY public.queries.id;

CREATE TABLE public.query_messages (
    id bigint NOT NULL,
    query_id bigint NOT NULL,
    sender text NOT NULL,
    sender_name text DEFAULT ''::text NOT NULL,
    body text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL
);

CREATE SEQUENCE public.query_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.query_messages_id_seq OWNED BY public.query_messages.id;

CREATE TABLE public.settings (
    key text NOT NULL,
    value text,
    funnel text DEFAULT 'paid'::text NOT NULL
);

CREATE TABLE public.slot_days (
    slot_date date NOT NULL,
    active boolean DEFAULT true NOT NULL,
    funnel text DEFAULT 'paid'::text NOT NULL
);

CREATE TABLE public.slots (
    id integer NOT NULL,
    slot_date date NOT NULL,
    slot_time text NOT NULL,
    status text DEFAULT 'available'::text NOT NULL,
    held_by_phone text,
    hold_expires_at timestamp with time zone,
    lead_phone text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    release_wave integer,
    manual boolean DEFAULT false NOT NULL,
    funnel text DEFAULT 'paid'::text NOT NULL
);

CREATE SEQUENCE public.slots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.slots_id_seq OWNED BY public.slots.id;

CREATE TABLE public.sms_cc_history (
    phone_tail text NOT NULL,
    course text NOT NULL,
    snap_date date NOT NULL,
    pct numeric
);

CREATE TABLE public.sms_payments (
    id text NOT NULL,
    phone_tail text NOT NULL,
    kind text,
    instalment_no integer,
    utr text,
    amount numeric,
    mode text,
    status text,
    payment_date date,
    verified_by text,
    verified_at timestamp with time zone,
    refund_status text,
    synced_at timestamp with time zone
);

CREATE TABLE public.sms_students (
    phone_tail text NOT NULL,
    patient_id text,
    batch_name text,
    batch_number integer,
    course text,
    access_status text,
    hc_stage text,
    hc_name text,
    hc_tl_name text,
    l1_hc_name text,
    track text,
    hc_assigned_at timestamp with time zone,
    synced_at timestamp with time zone,
    matched_via text,
    frozen boolean,
    freeze_date text,
    freeze_reason text,
    refund_reason text,
    sms_source text,
    sms_detail jsonb
);

CREATE TABLE public.staff_checkins (
    id bigint NOT NULL,
    user_id integer NOT NULL,
    kind text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    day date DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata'::text))::date NOT NULL,
    lat double precision,
    lng double precision,
    accuracy_m double precision,
    photo_id bigint,
    meta jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE SEQUENCE public.staff_checkins_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.staff_checkins_id_seq OWNED BY public.staff_checkins.id;

CREATE TABLE public.submissions (
    id integer NOT NULL,
    phone text,
    name text,
    email text,
    rzp_order_id text,
    rzp_payment_id text,
    amount numeric,
    paid boolean DEFAULT false NOT NULL,
    paid_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.submissions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.submissions_id_seq OWNED BY public.submissions.id;

CREATE TABLE public.tactical_explanations (
    meeting_id bigint NOT NULL,
    user_id integer NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.tactical_meetings (
    id bigint NOT NULL,
    name text NOT NULL,
    calc_from date NOT NULL,
    calc_to date NOT NULL,
    meeting_date date NOT NULL,
    created_by integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.tactical_meetings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.tactical_meetings_id_seq OWNED BY public.tactical_meetings.id;

CREATE TABLE public.tactical_tasks (
    id bigint NOT NULL,
    meeting_id bigint NOT NULL,
    user_id integer NOT NULL,
    body text NOT NULL,
    done_at timestamp with time zone,
    created_by integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    due_date date
);

CREATE SEQUENCE public.tactical_tasks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.tactical_tasks_id_seq OWNED BY public.tactical_tasks.id;

CREATE TABLE public.tata_calls (
    id bigint NOT NULL,
    call_key text NOT NULL,
    keys text[] DEFAULT '{}'::text[] NOT NULL,
    call_at timestamp with time zone NOT NULL,
    direction text DEFAULT ''::text NOT NULL,
    connected boolean DEFAULT false NOT NULL,
    talk_secs integer DEFAULT 0 NOT NULL,
    duration_secs integer,
    user_id integer,
    customer text DEFAULT ''::text NOT NULL,
    did text DEFAULT ''::text NOT NULL,
    agent_ids text[] DEFAULT '{}'::text[] NOT NULL,
    agent_name text DEFAULT ''::text NOT NULL,
    status text DEFAULT ''::text NOT NULL,
    talk_from text DEFAULT ''::text NOT NULL,
    answered_at timestamp with time zone,
    ended_at timestamp with time zone,
    recording_url text,
    from_hook boolean DEFAULT false NOT NULL,
    from_records boolean DEFAULT false NOT NULL,
    raw_hook jsonb,
    raw_records jsonb,
    parser_v integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.tata_calls_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.tata_calls_id_seq OWNED BY public.tata_calls.id;

CREATE TABLE public.testimonials (
    id integer NOT NULL,
    name text NOT NULL,
    body text,
    stat_before text,
    stat_after text,
    stat_text text,
    today text,
    image_file text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    image_id integer,
    funnel text DEFAULT 'paid'::text NOT NULL
);

CREATE SEQUENCE public.testimonials_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.testimonials_id_seq OWNED BY public.testimonials.id;

CREATE TABLE public.tm_account_checks (
    phone_tail text NOT NULL,
    state text,
    note text,
    checked_by text,
    checked_at timestamp with time zone
);

CREATE TABLE public.tm_chapter_changes (
    phone_tail text NOT NULL,
    chapter_id text NOT NULL,
    snap_date date NOT NULL,
    pct numeric,
    gained numeric
);

CREATE TABLE public.tm_chapters (
    phone_tail text NOT NULL,
    chapter_id text NOT NULL,
    course_id text,
    module_title text,
    chapter_title text,
    ord integer,
    pct numeric,
    status text,
    updated_at timestamp with time zone
);

CREATE TABLE public.tm_course_daily (
    phone_tail text NOT NULL,
    course_id text NOT NULL,
    snap_date date NOT NULL,
    course_title text,
    pct numeric,
    status text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    last_activity_at timestamp with time zone,
    watch_seconds numeric,
    updated_at timestamp with time zone
);

CREATE TABLE public.tm_ops (
    phone_tail text NOT NULL,
    batch_code text,
    updated_by text,
    updated_at timestamp with time zone
);

CREATE TABLE public.tm_students (
    phone_tail text NOT NULL,
    tm_user_id text,
    tm_name text,
    tm_email text,
    matched_by text,
    courses_enrolled integer,
    courses_completed integer,
    last_login_at timestamp with time zone,
    watch_seconds numeric,
    looked_up_at timestamp with time zone,
    synced_at timestamp with time zone,
    sync_error text
);

CREATE TABLE public.tm_subscriptions (
    sub_id text NOT NULL,
    phone_tail text NOT NULL,
    tm_user_id text,
    mango_id text,
    mango_title text,
    status text,
    subscribed_at timestamp with time zone,
    expired_at timestamp with time zone,
    seen_at timestamp with time zone
);

CREATE TABLE public.tm_transactions (
    txn_id text NOT NULL,
    phone_tail text NOT NULL,
    tm_user_id text,
    mango_title text,
    status text,
    cycle text,
    amount numeric,
    gst numeric,
    discount numeric,
    currency text,
    coupon text,
    occurred_at timestamp with time zone,
    refunded boolean,
    seen_at timestamp with time zone
);

CREATE TABLE public.unmatched_payments (
    id integer NOT NULL,
    payment_id text NOT NULL,
    order_id text,
    amount numeric DEFAULT 0 NOT NULL,
    currency text DEFAULT 'INR'::text NOT NULL,
    payer_email text,
    payer_phone text,
    notes jsonb,
    raw_payload jsonb NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved boolean DEFAULT false NOT NULL,
    resolved_at timestamp with time zone
);

CREATE SEQUENCE public.unmatched_payments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.unmatched_payments_id_seq OWNED BY public.unmatched_payments.id;

CREATE TABLE public.users (
    id integer NOT NULL,
    name text NOT NULL,
    phone text,
    pass_salt text NOT NULL,
    pass_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    role text,
    email text,
    department text,
    manager text,
    assistant_manager text,
    sf_account text,
    sf_ext text,
    sf_agent text,
    sf_caller text,
    is_active boolean DEFAULT true NOT NULL,
    auto_paused_at timestamp with time zone,
    auto_pause_reason text,
    last_active_at timestamp with time zone DEFAULT now(),
    pages text,
    photo text,
    photo_square text,
    enabled boolean DEFAULT true NOT NULL,
    seniority text
);

CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;

CREATE TABLE public.wa_messages (
    id bigint NOT NULL,
    wa_id text NOT NULL,
    name text,
    direction text NOT NULL,
    text text,
    type text DEFAULT 'text'::text,
    wati_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.wa_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.wa_messages_id_seq OWNED BY public.wa_messages.id;

CREATE TABLE public.wa_reads (
    wa_id text NOT NULL,
    read_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.webhook_events (
    id integer NOT NULL,
    source text NOT NULL,
    event_id text NOT NULL,
    event_type text NOT NULL,
    processed_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.webhook_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.webhook_events_id_seq OWNED BY public.webhook_events.id;

ALTER TABLE ONLY chat_memory.chat_messages ALTER COLUMN id SET DEFAULT nextval('chat_memory.chat_messages_id_seq'::regclass);

ALTER TABLE ONLY chat_memory.chat_summaries ALTER COLUMN id SET DEFAULT nextval('chat_memory.chat_summaries_id_seq'::regclass);

ALTER TABLE ONLY public.af_ad_leads ALTER COLUMN id SET DEFAULT nextval('public.af_ad_leads_id_seq'::regclass);

ALTER TABLE ONLY public.af_conversion_rows ALTER COLUMN id SET DEFAULT nextval('public.af_conversion_rows_id_seq'::regclass);

ALTER TABLE ONLY public.af_spend_rows ALTER COLUMN id SET DEFAULT nextval('public.af_spend_rows_id_seq'::regclass);

ALTER TABLE ONLY public.agent_hc_log ALTER COLUMN id SET DEFAULT nextval('public.agent_hc_log_id_seq'::regclass);

ALTER TABLE ONLY public.api_keys ALTER COLUMN id SET DEFAULT nextval('public.api_keys_id_seq'::regclass);

ALTER TABLE ONLY public.appt_change_requests ALTER COLUMN id SET DEFAULT nextval('public.appt_change_requests_id_seq'::regclass);

ALTER TABLE ONLY public.audit_logs ALTER COLUMN id SET DEFAULT nextval('public.audit_logs_id_seq'::regclass);

ALTER TABLE ONLY public.call_notes ALTER COLUMN id SET DEFAULT nextval('public.call_notes_id_seq'::regclass);

ALTER TABLE ONLY public.calls ALTER COLUMN id SET DEFAULT nextval('public.calls_id_seq'::regclass);

ALTER TABLE ONLY public.chat_messages ALTER COLUMN id SET DEFAULT nextval('public.chat_messages_id_seq'::regclass);

ALTER TABLE ONLY public.chat_rooms ALTER COLUMN id SET DEFAULT nextval('public.chat_rooms_id_seq'::regclass);

ALTER TABLE ONLY public.guide_clicks ALTER COLUMN id SET DEFAULT nextval('public.guide_clicks_id_seq'::regclass);

ALTER TABLE ONLY public.hc_moves ALTER COLUMN id SET DEFAULT nextval('public.hc_moves_id_seq'::regclass);

ALTER TABLE ONLY public.lead_arrivals ALTER COLUMN id SET DEFAULT nextval('public.lead_arrivals_id_seq'::regclass);

ALTER TABLE ONLY public.lead_assignments ALTER COLUMN id SET DEFAULT nextval('public.lead_assignments_id_seq'::regclass);

ALTER TABLE ONLY public.lead_claim_requests ALTER COLUMN id SET DEFAULT nextval('public.lead_claim_requests_id_seq'::regclass);

ALTER TABLE ONLY public.lead_repeats ALTER COLUMN id SET DEFAULT nextval('public.lead_repeats_id_seq'::regclass);

ALTER TABLE ONLY public.lead_uploads ALTER COLUMN id SET DEFAULT nextval('public.lead_uploads_id_seq'::regclass);

ALTER TABLE ONLY public.media ALTER COLUMN id SET DEFAULT nextval('public.media_id_seq'::regclass);

ALTER TABLE ONLY public.meet_links ALTER COLUMN id SET DEFAULT nextval('public.meet_links_id_seq'::regclass);

ALTER TABLE ONLY public.meet_recordings ALTER COLUMN id SET DEFAULT nextval('public.meet_recordings_id_seq'::regclass);

ALTER TABLE ONLY public.pay_support_messages ALTER COLUMN id SET DEFAULT nextval('public.pay_support_messages_id_seq'::regclass);

ALTER TABLE ONLY public.pay_support_requests ALTER COLUMN id SET DEFAULT nextval('public.pay_support_requests_id_seq'::regclass);

ALTER TABLE ONLY public.payments ALTER COLUMN id SET DEFAULT nextval('public.payments_id_seq'::regclass);

ALTER TABLE ONLY public.push_subscriptions ALTER COLUMN id SET DEFAULT nextval('public.push_subscriptions_id_seq'::regclass);

ALTER TABLE ONLY public.queries ALTER COLUMN id SET DEFAULT nextval('public.queries_id_seq'::regclass);

ALTER TABLE ONLY public.query_messages ALTER COLUMN id SET DEFAULT nextval('public.query_messages_id_seq'::regclass);

ALTER TABLE ONLY public.slots ALTER COLUMN id SET DEFAULT nextval('public.slots_id_seq'::regclass);

ALTER TABLE ONLY public.staff_checkins ALTER COLUMN id SET DEFAULT nextval('public.staff_checkins_id_seq'::regclass);

ALTER TABLE ONLY public.submissions ALTER COLUMN id SET DEFAULT nextval('public.submissions_id_seq'::regclass);

ALTER TABLE ONLY public.tactical_meetings ALTER COLUMN id SET DEFAULT nextval('public.tactical_meetings_id_seq'::regclass);

ALTER TABLE ONLY public.tactical_tasks ALTER COLUMN id SET DEFAULT nextval('public.tactical_tasks_id_seq'::regclass);

ALTER TABLE ONLY public.tata_calls ALTER COLUMN id SET DEFAULT nextval('public.tata_calls_id_seq'::regclass);

ALTER TABLE ONLY public.testimonials ALTER COLUMN id SET DEFAULT nextval('public.testimonials_id_seq'::regclass);

ALTER TABLE ONLY public.unmatched_payments ALTER COLUMN id SET DEFAULT nextval('public.unmatched_payments_id_seq'::regclass);

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);

ALTER TABLE ONLY public.wa_messages ALTER COLUMN id SET DEFAULT nextval('public.wa_messages_id_seq'::regclass);

ALTER TABLE ONLY public.webhook_events ALTER COLUMN id SET DEFAULT nextval('public.webhook_events_id_seq'::regclass);

ALTER TABLE ONLY chat_memory.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY chat_memory.chat_summaries
    ADD CONSTRAINT chat_summaries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY chat_memory.chat_summaries
    ADD CONSTRAINT chat_summaries_session_id_key UNIQUE (session_id);

ALTER TABLE ONLY public.adfarmer_backups
    ADD CONSTRAINT adfarmer_backups_pkey PRIMARY KEY (day, key);

ALTER TABLE ONLY public.adfarmer_docs
    ADD CONSTRAINT adfarmer_docs_pkey PRIMARY KEY (key);

ALTER TABLE ONLY public.af_ad_leads
    ADD CONSTRAINT af_ad_leads_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.af_ads
    ADD CONSTRAINT af_ads_number_key UNIQUE (number);

ALTER TABLE ONLY public.af_ads
    ADD CONSTRAINT af_ads_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.af_adsets
    ADD CONSTRAINT af_adsets_number_key UNIQUE (number);

ALTER TABLE ONLY public.af_adsets
    ADD CONSTRAINT af_adsets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.af_campaigns
    ADD CONSTRAINT af_campaigns_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.af_conversion_rows
    ADD CONSTRAINT af_conversion_rows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.af_spend_ads
    ADD CONSTRAINT af_spend_ads_pkey PRIMARY KEY (ad_number);

ALTER TABLE ONLY public.af_spend_adsets
    ADD CONSTRAINT af_spend_adsets_pkey PRIMARY KEY (adset_number);

ALTER TABLE ONLY public.af_spend_rows
    ADD CONSTRAINT af_spend_rows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.agent_hc_log
    ADD CONSTRAINT agent_hc_log_lead_phone_appt_at_key UNIQUE (lead_phone, appt_at);

ALTER TABLE ONLY public.agent_hc_log
    ADD CONSTRAINT agent_hc_log_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_key_hash_key UNIQUE (key_hash);

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.appt_change_requests
    ADD CONSTRAINT appt_change_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_pkey PRIMARY KEY (code);

ALTER TABLE ONLY public.call_notes
    ADD CONSTRAINT call_notes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.chat_members
    ADD CONSTRAINT chat_members_pkey PRIMARY KEY (room_id, user_id);

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.chat_rooms
    ADD CONSTRAINT chat_rooms_direct_key_key UNIQUE (direct_key);

ALTER TABLE ONLY public.chat_rooms
    ADD CONSTRAINT chat_rooms_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.goal_targets
    ADD CONSTRAINT goal_targets_pkey PRIMARY KEY (month);

ALTER TABLE ONLY public.guide_clicks
    ADD CONSTRAINT guide_clicks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.hc_moves
    ADD CONSTRAINT hc_moves_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.hc_sends
    ADD CONSTRAINT hc_sends_pkey PRIMARY KEY (lead_phone, appt_at);

ALTER TABLE ONLY public.lead_arrivals
    ADD CONSTRAINT lead_arrivals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.lead_assignments
    ADD CONSTRAINT lead_assignments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.lead_claim_requests
    ADD CONSTRAINT lead_claim_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.lead_repeats
    ADD CONSTRAINT lead_repeats_arrival_id_key UNIQUE (arrival_id);

ALTER TABLE ONLY public.lead_repeats
    ADD CONSTRAINT lead_repeats_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.lead_uploads
    ADD CONSTRAINT lead_uploads_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_pkey PRIMARY KEY (phone);

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.meet_accounts
    ADD CONSTRAINT meet_accounts_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.meet_links
    ADD CONSTRAINT meet_links_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.meet_recordings
    ADD CONSTRAINT meet_recordings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.meet_recordings
    ADD CONSTRAINT meet_recordings_recording_name_key UNIQUE (recording_name);

ALTER TABLE ONLY public.meta_ad_daily
    ADD CONSTRAINT meta_ad_daily_pkey PRIMARY KEY (ad_id, day);

ALTER TABLE ONLY public.meta_ads
    ADD CONSTRAINT meta_ads_pkey PRIMARY KEY (ad_id);

ALTER TABLE ONLY public.meta_adsets
    ADD CONSTRAINT meta_adsets_pkey PRIMARY KEY (adset_id);

ALTER TABLE ONLY public.oauth_clients
    ADD CONSTRAINT oauth_clients_pkey PRIMARY KEY (client_id);

ALTER TABLE ONLY public.oauth_tokens
    ADD CONSTRAINT oauth_tokens_pkey PRIMARY KEY (token_hash);

ALTER TABLE ONLY public.pay_support_messages
    ADD CONSTRAINT pay_support_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pay_support_requests
    ADD CONSTRAINT pay_support_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_payment_id_key UNIQUE (payment_id);

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pennovate_orders
    ADD CONSTRAINT pennovate_orders_pkey PRIMARY KEY (sheet_row);

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint);

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.queries
    ADD CONSTRAINT queries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.query_messages
    ADD CONSTRAINT query_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_key_funnel_pk PRIMARY KEY (key, funnel);

ALTER TABLE ONLY public.slot_days
    ADD CONSTRAINT slot_days_date_funnel_pk PRIMARY KEY (slot_date, funnel);

ALTER TABLE ONLY public.slots
    ADD CONSTRAINT slots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sms_cc_history
    ADD CONSTRAINT sms_cc_history_pkey PRIMARY KEY (phone_tail, course, snap_date);

ALTER TABLE ONLY public.sms_payments
    ADD CONSTRAINT sms_payments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sms_students
    ADD CONSTRAINT sms_students_pkey PRIMARY KEY (phone_tail);

ALTER TABLE ONLY public.staff_checkins
    ADD CONSTRAINT staff_checkins_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tactical_explanations
    ADD CONSTRAINT tactical_explanations_pkey PRIMARY KEY (meeting_id, user_id);

ALTER TABLE ONLY public.tactical_meetings
    ADD CONSTRAINT tactical_meetings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tactical_tasks
    ADD CONSTRAINT tactical_tasks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tata_calls
    ADD CONSTRAINT tata_calls_call_key_key UNIQUE (call_key);

ALTER TABLE ONLY public.tata_calls
    ADD CONSTRAINT tata_calls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.testimonials
    ADD CONSTRAINT testimonials_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tm_account_checks
    ADD CONSTRAINT tm_account_checks_pkey PRIMARY KEY (phone_tail);

ALTER TABLE ONLY public.tm_chapter_changes
    ADD CONSTRAINT tm_chapter_changes_pkey PRIMARY KEY (phone_tail, chapter_id, snap_date);

ALTER TABLE ONLY public.tm_chapters
    ADD CONSTRAINT tm_chapters_pkey PRIMARY KEY (phone_tail, chapter_id);

ALTER TABLE ONLY public.tm_course_daily
    ADD CONSTRAINT tm_course_daily_pkey PRIMARY KEY (phone_tail, course_id, snap_date);

ALTER TABLE ONLY public.tm_ops
    ADD CONSTRAINT tm_ops_pkey PRIMARY KEY (phone_tail);

ALTER TABLE ONLY public.tm_students
    ADD CONSTRAINT tm_students_pkey PRIMARY KEY (phone_tail);

ALTER TABLE ONLY public.tm_subscriptions
    ADD CONSTRAINT tm_subscriptions_pkey PRIMARY KEY (sub_id);

ALTER TABLE ONLY public.tm_transactions
    ADD CONSTRAINT tm_transactions_pkey PRIMARY KEY (txn_id);

ALTER TABLE ONLY public.unmatched_payments
    ADD CONSTRAINT unmatched_payments_payment_id_key UNIQUE (payment_id);

ALTER TABLE ONLY public.unmatched_payments
    ADD CONSTRAINT unmatched_payments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_phone_key UNIQUE (phone);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.wa_messages
    ADD CONSTRAINT wa_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.wa_reads
    ADD CONSTRAINT wa_reads_pkey PRIMARY KEY (wa_id);

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_source_event_id_key UNIQUE (source, event_id);

CREATE INDEX chat_messages_session_idx ON chat_memory.chat_messages USING btree (session_id, created_at);

CREATE INDEX af_ad_leads_ad_number_idx ON public.af_ad_leads USING btree (ad_number);

CREATE INDEX af_ad_leads_phone_idx ON public.af_ad_leads USING btree (phone);

CREATE INDEX af_ad_leads_utm_content_idx ON public.af_ad_leads USING btree (utm_content);

CREATE INDEX af_ads_number_idx ON public.af_ads USING btree (number);

CREATE INDEX af_ads_utm_content_idx ON public.af_ads USING btree (utm_content);

CREATE INDEX af_campaigns_number_idx ON public.af_campaigns USING btree (number);

CREATE INDEX af_conversion_rows_phone_idx ON public.af_conversion_rows USING btree (phone);

CREATE INDEX af_spend_rows_ad_number_idx ON public.af_spend_rows USING btree (ad_number);

CREATE INDEX agent_hc_log_created_idx ON public.agent_hc_log USING btree (created_at DESC);

CREATE INDEX appt_change_lead_idx ON public.appt_change_requests USING btree (lead_phone, created_at DESC);

CREATE UNIQUE INDEX appt_change_open_uq ON public.appt_change_requests USING btree (lead_phone, setter_id) WHERE (status = ANY (ARRAY['pending'::text, 'approved'::text]));

CREATE INDEX appt_change_status_idx ON public.appt_change_requests USING btree (status, created_at DESC);

CREATE INDEX audit_logs_action_idx ON public.audit_logs USING btree (action);

CREATE INDEX audit_logs_created_idx ON public.audit_logs USING btree (created_at DESC, id DESC);

CREATE INDEX audit_logs_module_idx ON public.audit_logs USING btree (module);

CREATE INDEX audit_logs_user_idx ON public.audit_logs USING btree (user_id, created_at DESC);

CREATE INDEX chat_members_user_idx ON public.chat_members USING btree (user_id);

CREATE INDEX chat_messages_room_idx ON public.chat_messages USING btree (room_id, id);

CREATE INDEX guide_clicks_visitor_at ON public.guide_clicks USING btree (visitor_id, clicked_at);

CREATE INDEX hc_moves_batch_idx ON public.hc_moves USING btree (batch_id);

CREATE INDEX hc_moves_from_idx ON public.hc_moves USING btree (from_coach_id, created_at DESC);

CREATE INDEX hc_moves_to_idx ON public.hc_moves USING btree (to_coach_id, created_at DESC);

CREATE INDEX idx_batches_window ON public.batches USING btree (start_date, end_date);

CREATE INDEX idx_call_notes_caller ON public.call_notes USING btree (caller_id, created_at DESC);

CREATE INDEX idx_call_notes_lead ON public.call_notes USING btree (lead_phone, created_at DESC);

CREATE INDEX idx_calls_active ON public.calls USING btree (caller_id) WHERE (status <> ALL (ARRAY['completed'::text, 'failed'::text, 'hangup'::text, 'customer_missed'::text, 'agent_missed'::text]));

CREATE INDEX idx_calls_caller ON public.calls USING btree (caller_id, created_at DESC);

CREATE INDEX idx_lead_assign_lead ON public.lead_assignments USING btree (lead_phone, created_at DESC);

CREATE INDEX idx_leads_assigned_open ON public.leads USING btree (assigned_user_id, completed_at, next_batch_parked);

CREATE INDEX idx_leads_assigned_user ON public.leads USING btree (assigned_user_id);

CREATE INDEX idx_leads_follow_up_at ON public.leads USING btree (follow_up_at);

CREATE INDEX idx_leads_funnel ON public.leads USING btree (funnel);

CREATE INDEX idx_leads_paid ON public.leads USING btree (paid);

CREATE INDEX idx_payments_created ON public.payments USING btree (created_at DESC);

CREATE INDEX idx_slots_date ON public.slots USING btree (slot_date);

CREATE INDEX idx_slots_date_time ON public.slots USING btree (slot_date, slot_time);

CREATE INDEX idx_slots_funnel ON public.slots USING btree (funnel);

CREATE INDEX idx_slots_status ON public.slots USING btree (status);

CREATE INDEX idx_submissions_created ON public.submissions USING btree (created_at DESC);

CREATE INDEX idx_wa_messages_thread ON public.wa_messages USING btree (wa_id, created_at);

CREATE UNIQUE INDEX idx_wa_messages_watiid ON public.wa_messages USING btree (wati_id) WHERE (wati_id IS NOT NULL);

CREATE INDEX lead_arrivals_phone_at ON public.lead_arrivals USING btree (phone, arrived_at);

CREATE INDEX lead_arrivals_visitor ON public.lead_arrivals USING btree (visitor_id) WHERE (visitor_id IS NOT NULL);

CREATE UNIQUE INDEX lead_claim_open_uq ON public.lead_claim_requests USING btree (lead_phone, setter_id) WHERE (status = 'pending'::text);

CREATE INDEX lead_claim_status_idx ON public.lead_claim_requests USING btree (status, created_at DESC);

CREATE INDEX lead_repeats_created_idx ON public.lead_repeats USING btree (created_at DESC);

CREATE INDEX lead_repeats_phone_idx ON public.lead_repeats USING btree (phone, id DESC);

CREATE INDEX leads_hc_user_id_idx ON public.leads USING btree (hc_user_id);

CREATE INDEX meet_links_lead_idx ON public.meet_links USING btree (lead_phone, coach_id, id DESC);

CREATE INDEX meet_links_space_idx ON public.meet_links USING btree (space_name);

CREATE INDEX meet_rec_lead_idx ON public.meet_recordings USING btree (lead_phone, start_at DESC);

CREATE INDEX meet_rec_status_idx ON public.meet_recordings USING btree (status, start_at DESC);

CREATE INDEX meta_ad_daily_camp_day ON public.meta_ad_daily USING btree (campaign_id, day);

CREATE INDEX oauth_tokens_exp_idx ON public.oauth_tokens USING btree (expires_at);

CREATE INDEX pay_support_msg_idx ON public.pay_support_messages USING btree (request_id, id);

CREATE INDEX pay_support_req_idx ON public.pay_support_requests USING btree (last_msg_at DESC);

CREATE INDEX pennovate_orders_phone ON public.pennovate_orders USING btree (phone, purchased_at);

CREATE INDEX push_subscriptions_user_idx ON public.push_subscriptions USING btree (user_id);

CREATE INDEX queries_author_idx ON public.queries USING btree (author_id, created_at DESC);

CREATE INDEX queries_status_idx ON public.queries USING btree (status, last_msg_at DESC);

CREATE INDEX query_messages_q_idx ON public.query_messages USING btree (query_id, id);

CREATE INDEX sms_payments_tail ON public.sms_payments USING btree (phone_tail);

CREATE INDEX staff_checkins_user_day_idx ON public.staff_checkins USING btree (user_id, day, at);

CREATE INDEX tata_calls_at ON public.tata_calls USING btree (call_at);

CREATE INDEX tata_calls_customer_at ON public.tata_calls USING btree (customer, call_at);

CREATE INDEX tata_calls_keys ON public.tata_calls USING gin (keys);

CREATE INDEX tata_calls_user_at ON public.tata_calls USING btree (user_id, call_at);

CREATE INDEX tm_subscriptions_tail ON public.tm_subscriptions USING btree (phone_tail);

CREATE INDEX tm_transactions_tail ON public.tm_transactions USING btree (phone_tail);

CREATE UNIQUE INDEX uq_calls_provider_call ON public.calls USING btree (provider, provider_call_id) WHERE (provider_call_id IS NOT NULL);

CREATE UNIQUE INDEX users_email_lower_key ON public.users USING btree (lower(email)) WHERE ((email IS NOT NULL) AND (email <> ''::text));

ALTER TABLE ONLY public.af_ads
    ADD CONSTRAINT af_ads_adset_id_fkey FOREIGN KEY (adset_id) REFERENCES public.af_adsets(id);

ALTER TABLE ONLY public.af_ads
    ADD CONSTRAINT af_ads_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.af_campaigns(id);

ALTER TABLE ONLY public.af_adsets
    ADD CONSTRAINT af_adsets_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.af_campaigns(id);

ALTER TABLE ONLY public.chat_members
    ADD CONSTRAINT chat_members_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.chat_rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.chat_rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_hc_user_id_fkey FOREIGN KEY (hc_user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.pay_support_messages
    ADD CONSTRAINT pay_support_messages_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.pay_support_requests(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.query_messages
    ADD CONSTRAINT query_messages_query_id_fkey FOREIGN KEY (query_id) REFERENCES public.queries(id) ON DELETE CASCADE;
