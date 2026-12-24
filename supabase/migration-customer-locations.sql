-- Where each customer actually is, as a pair of coordinates.
--
-- customer_profiles.address already holds the street address, typed by hand
-- and researched -- 146 of our 207 accounts have one. A street address is not
-- a position, though: putting 146 pins on a map means turning each of those
-- strings into a latitude and longitude, and that is a call to somebody
-- else's geocoder.
--
-- Doing it on page load would be 146 external requests every time anybody
-- opened the map, which is both slow and a good way to be rate-limited off
-- the free geocoder for good. So the answer is kept here. An address is
-- geocoded once, and then never again unless the address itself changes --
-- which is what address_hash is for: the cron re-geocodes a row whose hash no
-- longer matches the profile it came from, and leaves every other row alone.
--
-- Deliberately a separate table rather than two more columns on
-- customer_profiles. A profile row is edited by people, through the customer
-- page; these values are written by a machine and should never be typed in or
-- overwritten by a form post that happened to include them. Keyed on the same
-- customer id, so a join is free either way.
--
-- Run once in the Supabase SQL editor. Safe to re-run.

create table if not exists customer_locations (
  customer_id   text primary key,          -- the RingLogix domain id, same key as customer_profiles
  lat           double precision not null,
  lon           double precision not null,
  -- What the geocoder matched, in its own words. Kept so a pin that lands in
  -- the wrong town can be diagnosed without re-running anything: if this says
  -- "Ventura County" where the address said a street, the match was coarse.
  matched       text,
  -- How exact the match was: "rooftop" (a building), "street", "locality"
  -- (the town centre, because nothing better was found), or "manual".
  precision     text not null default 'street',
  -- Which geocoder answered. One day this may not be the only one.
  source        text not null default 'nominatim',
  -- The address this position was derived from, hashed. A changed address
  -- means a stale position, and this is how the cron notices.
  address_hash  text not null,
  geocoded_at   timestamptz not null default now()
);

create index if not exists customer_locations_geocoded_idx on customer_locations (geocoded_at);

-- Readable by anyone signed in, writable only by the service role.
--
-- The read half matches customer_profiles next door: these coordinates are a
-- restatement of an address the browser can already read, so hiding them
-- would protect nothing. The write half is deliberately narrower than that
-- table's "authenticated read/write". Nothing in the app asks a person where
-- a customer is -- the geocoder answers that -- so a browser that can move a
-- pin is a browser that can put a customer in the wrong county with no edit
-- trail. Writes go through the cron route, which holds the service key.
alter table customer_locations enable row level security;

drop policy if exists "authenticated read" on customer_locations;
create policy "authenticated read" on customer_locations
  for select using (auth.role() = 'authenticated');
