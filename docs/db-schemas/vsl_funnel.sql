--
-- PostgreSQL database dump
--

\restrict P4FdnNI1mA0PuJCRoVdH4UgHskXHq2pVeMFOfiCdDM5XTGOMQ5H4Pb1F6h73M9l

-- Dumped from database version 16.15 (Debian 16.15-1.pgdg13+2)
-- Dumped by pg_dump version 16.15 (Homebrew)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: chat_memory; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA chat_memory;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: chat_messages; Type: TABLE; Schema: chat_memory; Owner: -
--

CREATE TABLE chat_memory.chat_messages (
    id bigint NOT NULL,
    session_id text NOT NULL,
    role text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_messages_id_seq; Type: SEQUENCE; Schema: chat_memory; Owner: -
--

CREATE SEQUENCE chat_memory.chat_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: chat_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: chat_memory; Owner: -
--

ALTER SEQUENCE chat_memory.chat_messages_id_seq OWNED BY chat_memory.chat_messages.id;


--
-- Name: chat_summaries; Type: TABLE; Schema: chat_memory; Owner: -
--

CREATE TABLE chat_memory.chat_summaries (
    id bigint NOT NULL,
    session_id text NOT NULL,
    summary text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_summaries_id_seq; Type: SEQUENCE; Schema: chat_memory; Owner: -
--

CREATE SEQUENCE chat_memory.chat_summaries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: chat_summaries_id_seq; Type: SEQUENCE OWNED BY; Schema: chat_memory; Owner: -
--

ALTER SEQUENCE chat_memory.chat_summaries_id_seq OWNED BY chat_memory.chat_summaries.id;


--
-- Name: adfarmer_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.adfarmer_backups (
    day date NOT NULL,
    key text NOT NULL,
    value jsonb NOT NULL,
    saved_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: adfarmer_docs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.adfarmer_docs (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: af_ad_leads; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: af_ad_leads_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.af_ad_leads_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: af_ad_leads_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.af_ad_leads_id_seq OWNED BY public.af_ad_leads.id;


--
-- Name: af_ads; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: af_adsets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.af_adsets (
    id text NOT NULL,
    number text,
    name text,
    type text,
    campaign_id text,
    historical_ad_range jsonb,
    created_at timestamp with time zone
);


--
-- Name: af_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.af_campaigns (
    id text NOT NULL,
    number text,
    name text,
    type text,
    created_at timestamp with time zone
);


--
-- Name: af_conversion_rows; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: af_conversion_rows_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.af_conversion_rows_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: af_conversion_rows_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.af_conversion_rows_id_seq OWNED BY public.af_conversion_rows.id;


--
-- Name: af_spend_ads; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: af_spend_adsets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.af_spend_adsets (
    adset_number text NOT NULL,
    meta_adset_id text,
    goal text,
    daily numeric,
    destination text,
    lifetime numeric,
    status text
);


--
-- Name: af_spend_rows; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: af_spend_rows_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.af_spend_rows_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: af_spend_rows_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.af_spend_rows_id_seq OWNED BY public.af_spend_rows.id;


--
-- Name: batches; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: call_notes; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: call_notes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.call_notes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: call_notes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.call_notes_id_seq OWNED BY public.call_notes.id;


--
-- Name: calls; Type: TABLE; Schema: public; Owner: -
--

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
    provider_hangup_id text
);


--
-- Name: calls_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calls_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calls_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calls_id_seq OWNED BY public.calls.id;


--
-- Name: lead_arrivals; Type: TABLE; Schema: public; Owner: -
--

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
    landing_page_url text
);


--
-- Name: lead_arrivals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lead_arrivals_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lead_arrivals_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lead_arrivals_id_seq OWNED BY public.lead_arrivals.id;


--
-- Name: lead_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lead_assignments (
    id integer NOT NULL,
    lead_phone text NOT NULL,
    caller_id integer,
    kind text,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: lead_assignments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lead_assignments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lead_assignments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lead_assignments_id_seq OWNED BY public.lead_assignments.id;


--
-- Name: lead_uploads; Type: TABLE; Schema: public; Owner: -
--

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
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: lead_uploads_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lead_uploads_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lead_uploads_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lead_uploads_id_seq OWNED BY public.lead_uploads.id;


--
-- Name: leads; Type: TABLE; Schema: public; Owner: -
--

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
    appt_history jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: media; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media (
    id integer NOT NULL,
    kind text,
    mimetype text DEFAULT 'application/octet-stream'::text NOT NULL,
    data bytea NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: media_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.media_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: media_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.media_id_seq OWNED BY public.media.id;


--
-- Name: meta_ad_daily; Type: TABLE; Schema: public; Owner: -
--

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
    video_thruplay bigint DEFAULT 0
);


--
-- Name: payments; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: payments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.payments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: payments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.payments_id_seq OWNED BY public.payments.id;


--
-- Name: settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settings (
    key text NOT NULL,
    value text,
    funnel text DEFAULT 'paid'::text NOT NULL
);


--
-- Name: slot_days; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.slot_days (
    slot_date date NOT NULL,
    active boolean DEFAULT true NOT NULL,
    funnel text DEFAULT 'paid'::text NOT NULL
);


--
-- Name: slots; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: slots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.slots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: slots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.slots_id_seq OWNED BY public.slots.id;


--
-- Name: submissions; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: submissions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.submissions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: submissions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.submissions_id_seq OWNED BY public.submissions.id;


--
-- Name: tactical_meetings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tactical_meetings (
    id bigint NOT NULL,
    name text NOT NULL,
    calc_from date NOT NULL,
    calc_to date NOT NULL,
    meeting_date date NOT NULL,
    created_by integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tactical_meetings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tactical_meetings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tactical_meetings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tactical_meetings_id_seq OWNED BY public.tactical_meetings.id;


--
-- Name: testimonials; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: testimonials_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.testimonials_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: testimonials_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.testimonials_id_seq OWNED BY public.testimonials.id;


--
-- Name: unmatched_payments; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: unmatched_payments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.unmatched_payments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: unmatched_payments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.unmatched_payments_id_seq OWNED BY public.unmatched_payments.id;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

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
    pages text
);


--
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;


--
-- Name: wa_messages; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: wa_messages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.wa_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: wa_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.wa_messages_id_seq OWNED BY public.wa_messages.id;


--
-- Name: wa_reads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wa_reads (
    wa_id text NOT NULL,
    read_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: webhook_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.webhook_events (
    id integer NOT NULL,
    source text NOT NULL,
    event_id text NOT NULL,
    event_type text NOT NULL,
    processed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: webhook_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.webhook_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: webhook_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.webhook_events_id_seq OWNED BY public.webhook_events.id;


--
-- Name: chat_messages id; Type: DEFAULT; Schema: chat_memory; Owner: -
--

ALTER TABLE ONLY chat_memory.chat_messages ALTER COLUMN id SET DEFAULT nextval('chat_memory.chat_messages_id_seq'::regclass);


--
-- Name: chat_summaries id; Type: DEFAULT; Schema: chat_memory; Owner: -
--

ALTER TABLE ONLY chat_memory.chat_summaries ALTER COLUMN id SET DEFAULT nextval('chat_memory.chat_summaries_id_seq'::regclass);


--
-- Name: af_ad_leads id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_ad_leads ALTER COLUMN id SET DEFAULT nextval('public.af_ad_leads_id_seq'::regclass);


--
-- Name: af_conversion_rows id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_conversion_rows ALTER COLUMN id SET DEFAULT nextval('public.af_conversion_rows_id_seq'::regclass);


--
-- Name: af_spend_rows id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_spend_rows ALTER COLUMN id SET DEFAULT nextval('public.af_spend_rows_id_seq'::regclass);


--
-- Name: call_notes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_notes ALTER COLUMN id SET DEFAULT nextval('public.call_notes_id_seq'::regclass);


--
-- Name: calls id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calls ALTER COLUMN id SET DEFAULT nextval('public.calls_id_seq'::regclass);


--
-- Name: lead_arrivals id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_arrivals ALTER COLUMN id SET DEFAULT nextval('public.lead_arrivals_id_seq'::regclass);


--
-- Name: lead_assignments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_assignments ALTER COLUMN id SET DEFAULT nextval('public.lead_assignments_id_seq'::regclass);


--
-- Name: lead_uploads id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_uploads ALTER COLUMN id SET DEFAULT nextval('public.lead_uploads_id_seq'::regclass);


--
-- Name: media id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media ALTER COLUMN id SET DEFAULT nextval('public.media_id_seq'::regclass);


--
-- Name: payments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments ALTER COLUMN id SET DEFAULT nextval('public.payments_id_seq'::regclass);


--
-- Name: slots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slots ALTER COLUMN id SET DEFAULT nextval('public.slots_id_seq'::regclass);


--
-- Name: submissions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions ALTER COLUMN id SET DEFAULT nextval('public.submissions_id_seq'::regclass);


--
-- Name: tactical_meetings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tactical_meetings ALTER COLUMN id SET DEFAULT nextval('public.tactical_meetings_id_seq'::regclass);


--
-- Name: testimonials id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.testimonials ALTER COLUMN id SET DEFAULT nextval('public.testimonials_id_seq'::regclass);


--
-- Name: unmatched_payments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unmatched_payments ALTER COLUMN id SET DEFAULT nextval('public.unmatched_payments_id_seq'::regclass);


--
-- Name: users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);


--
-- Name: wa_messages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wa_messages ALTER COLUMN id SET DEFAULT nextval('public.wa_messages_id_seq'::regclass);


--
-- Name: webhook_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events ALTER COLUMN id SET DEFAULT nextval('public.webhook_events_id_seq'::regclass);


--
-- Name: chat_messages chat_messages_pkey; Type: CONSTRAINT; Schema: chat_memory; Owner: -
--

ALTER TABLE ONLY chat_memory.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);


--
-- Name: chat_summaries chat_summaries_pkey; Type: CONSTRAINT; Schema: chat_memory; Owner: -
--

ALTER TABLE ONLY chat_memory.chat_summaries
    ADD CONSTRAINT chat_summaries_pkey PRIMARY KEY (id);


--
-- Name: chat_summaries chat_summaries_session_id_key; Type: CONSTRAINT; Schema: chat_memory; Owner: -
--

ALTER TABLE ONLY chat_memory.chat_summaries
    ADD CONSTRAINT chat_summaries_session_id_key UNIQUE (session_id);


--
-- Name: adfarmer_backups adfarmer_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.adfarmer_backups
    ADD CONSTRAINT adfarmer_backups_pkey PRIMARY KEY (day, key);


--
-- Name: adfarmer_docs adfarmer_docs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.adfarmer_docs
    ADD CONSTRAINT adfarmer_docs_pkey PRIMARY KEY (key);


--
-- Name: af_ad_leads af_ad_leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_ad_leads
    ADD CONSTRAINT af_ad_leads_pkey PRIMARY KEY (id);


--
-- Name: af_ads af_ads_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_ads
    ADD CONSTRAINT af_ads_number_key UNIQUE (number);


--
-- Name: af_ads af_ads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_ads
    ADD CONSTRAINT af_ads_pkey PRIMARY KEY (id);


--
-- Name: af_adsets af_adsets_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_adsets
    ADD CONSTRAINT af_adsets_number_key UNIQUE (number);


--
-- Name: af_adsets af_adsets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_adsets
    ADD CONSTRAINT af_adsets_pkey PRIMARY KEY (id);


--
-- Name: af_campaigns af_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_campaigns
    ADD CONSTRAINT af_campaigns_pkey PRIMARY KEY (id);


--
-- Name: af_conversion_rows af_conversion_rows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_conversion_rows
    ADD CONSTRAINT af_conversion_rows_pkey PRIMARY KEY (id);


--
-- Name: af_spend_ads af_spend_ads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_spend_ads
    ADD CONSTRAINT af_spend_ads_pkey PRIMARY KEY (ad_number);


--
-- Name: af_spend_adsets af_spend_adsets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_spend_adsets
    ADD CONSTRAINT af_spend_adsets_pkey PRIMARY KEY (adset_number);


--
-- Name: af_spend_rows af_spend_rows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_spend_rows
    ADD CONSTRAINT af_spend_rows_pkey PRIMARY KEY (id);


--
-- Name: batches batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.batches
    ADD CONSTRAINT batches_pkey PRIMARY KEY (code);


--
-- Name: call_notes call_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.call_notes
    ADD CONSTRAINT call_notes_pkey PRIMARY KEY (id);


--
-- Name: calls calls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_pkey PRIMARY KEY (id);


--
-- Name: lead_arrivals lead_arrivals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_arrivals
    ADD CONSTRAINT lead_arrivals_pkey PRIMARY KEY (id);


--
-- Name: lead_assignments lead_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_assignments
    ADD CONSTRAINT lead_assignments_pkey PRIMARY KEY (id);


--
-- Name: lead_uploads lead_uploads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_uploads
    ADD CONSTRAINT lead_uploads_pkey PRIMARY KEY (id);


--
-- Name: leads leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_pkey PRIMARY KEY (phone);


--
-- Name: media media_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_pkey PRIMARY KEY (id);


--
-- Name: meta_ad_daily meta_ad_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_ad_daily
    ADD CONSTRAINT meta_ad_daily_pkey PRIMARY KEY (ad_id, day);


--
-- Name: payments payments_payment_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_payment_id_key UNIQUE (payment_id);


--
-- Name: payments payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (id);


--
-- Name: settings settings_key_funnel_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_key_funnel_pk PRIMARY KEY (key, funnel);


--
-- Name: slot_days slot_days_date_funnel_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slot_days
    ADD CONSTRAINT slot_days_date_funnel_pk PRIMARY KEY (slot_date, funnel);


--
-- Name: slots slots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slots
    ADD CONSTRAINT slots_pkey PRIMARY KEY (id);


--
-- Name: submissions submissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_pkey PRIMARY KEY (id);


--
-- Name: tactical_meetings tactical_meetings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tactical_meetings
    ADD CONSTRAINT tactical_meetings_pkey PRIMARY KEY (id);


--
-- Name: testimonials testimonials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.testimonials
    ADD CONSTRAINT testimonials_pkey PRIMARY KEY (id);


--
-- Name: unmatched_payments unmatched_payments_payment_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unmatched_payments
    ADD CONSTRAINT unmatched_payments_payment_id_key UNIQUE (payment_id);


--
-- Name: unmatched_payments unmatched_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unmatched_payments
    ADD CONSTRAINT unmatched_payments_pkey PRIMARY KEY (id);


--
-- Name: users users_phone_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_phone_key UNIQUE (phone);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: wa_messages wa_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wa_messages
    ADD CONSTRAINT wa_messages_pkey PRIMARY KEY (id);


--
-- Name: wa_reads wa_reads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wa_reads
    ADD CONSTRAINT wa_reads_pkey PRIMARY KEY (wa_id);


--
-- Name: webhook_events webhook_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_pkey PRIMARY KEY (id);


--
-- Name: webhook_events webhook_events_source_event_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_source_event_id_key UNIQUE (source, event_id);


--
-- Name: chat_messages_session_idx; Type: INDEX; Schema: chat_memory; Owner: -
--

CREATE INDEX chat_messages_session_idx ON chat_memory.chat_messages USING btree (session_id, created_at);


--
-- Name: af_ad_leads_ad_number_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX af_ad_leads_ad_number_idx ON public.af_ad_leads USING btree (ad_number);


--
-- Name: af_ad_leads_phone_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX af_ad_leads_phone_idx ON public.af_ad_leads USING btree (phone);


--
-- Name: af_ad_leads_utm_content_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX af_ad_leads_utm_content_idx ON public.af_ad_leads USING btree (utm_content);


--
-- Name: af_ads_number_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX af_ads_number_idx ON public.af_ads USING btree (number);


--
-- Name: af_ads_utm_content_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX af_ads_utm_content_idx ON public.af_ads USING btree (utm_content);


--
-- Name: af_campaigns_number_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX af_campaigns_number_idx ON public.af_campaigns USING btree (number);


--
-- Name: af_conversion_rows_phone_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX af_conversion_rows_phone_idx ON public.af_conversion_rows USING btree (phone);


--
-- Name: af_spend_rows_ad_number_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX af_spend_rows_ad_number_idx ON public.af_spend_rows USING btree (ad_number);


--
-- Name: idx_batches_window; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_batches_window ON public.batches USING btree (start_date, end_date);


--
-- Name: idx_call_notes_caller; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_call_notes_caller ON public.call_notes USING btree (caller_id, created_at DESC);


--
-- Name: idx_call_notes_lead; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_call_notes_lead ON public.call_notes USING btree (lead_phone, created_at DESC);


--
-- Name: idx_calls_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_calls_active ON public.calls USING btree (caller_id) WHERE (status <> ALL (ARRAY['completed'::text, 'failed'::text, 'hangup'::text, 'customer_missed'::text, 'agent_missed'::text]));


--
-- Name: idx_calls_caller; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_calls_caller ON public.calls USING btree (caller_id, created_at DESC);


--
-- Name: idx_lead_assign_lead; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lead_assign_lead ON public.lead_assignments USING btree (lead_phone, created_at DESC);


--
-- Name: idx_leads_assigned_open; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_assigned_open ON public.leads USING btree (assigned_user_id, completed_at, next_batch_parked);


--
-- Name: idx_leads_assigned_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_assigned_user ON public.leads USING btree (assigned_user_id);


--
-- Name: idx_leads_follow_up_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_follow_up_at ON public.leads USING btree (follow_up_at);


--
-- Name: idx_leads_funnel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_funnel ON public.leads USING btree (funnel);


--
-- Name: idx_leads_paid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_paid ON public.leads USING btree (paid);


--
-- Name: idx_payments_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_payments_created ON public.payments USING btree (created_at DESC);


--
-- Name: idx_slots_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_slots_date ON public.slots USING btree (slot_date);


--
-- Name: idx_slots_date_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_slots_date_time ON public.slots USING btree (slot_date, slot_time);


--
-- Name: idx_slots_funnel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_slots_funnel ON public.slots USING btree (funnel);


--
-- Name: idx_slots_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_slots_status ON public.slots USING btree (status);


--
-- Name: idx_submissions_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_submissions_created ON public.submissions USING btree (created_at DESC);


--
-- Name: idx_wa_messages_thread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_wa_messages_thread ON public.wa_messages USING btree (wa_id, created_at);


--
-- Name: idx_wa_messages_watiid; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_wa_messages_watiid ON public.wa_messages USING btree (wati_id) WHERE (wati_id IS NOT NULL);


--
-- Name: lead_arrivals_phone_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX lead_arrivals_phone_at ON public.lead_arrivals USING btree (phone, arrived_at);


--
-- Name: leads_hc_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leads_hc_user_id_idx ON public.leads USING btree (hc_user_id);


--
-- Name: meta_ad_daily_camp_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meta_ad_daily_camp_day ON public.meta_ad_daily USING btree (campaign_id, day);


--
-- Name: uq_calls_provider_call; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_calls_provider_call ON public.calls USING btree (provider, provider_call_id) WHERE (provider_call_id IS NOT NULL);


--
-- Name: users_email_lower_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_email_lower_key ON public.users USING btree (lower(email)) WHERE ((email IS NOT NULL) AND (email <> ''::text));


--
-- Name: af_ads af_ads_adset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_ads
    ADD CONSTRAINT af_ads_adset_id_fkey FOREIGN KEY (adset_id) REFERENCES public.af_adsets(id);


--
-- Name: af_ads af_ads_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_ads
    ADD CONSTRAINT af_ads_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.af_campaigns(id);


--
-- Name: af_adsets af_adsets_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.af_adsets
    ADD CONSTRAINT af_adsets_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.af_campaigns(id);


--
-- Name: leads leads_hc_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_hc_user_id_fkey FOREIGN KEY (hc_user_id) REFERENCES public.users(id);


--
-- PostgreSQL database dump complete
--

\unrestrict P4FdnNI1mA0PuJCRoVdH4UgHskXHq2pVeMFOfiCdDM5XTGOMQ5H4Pb1F6h73M9l

