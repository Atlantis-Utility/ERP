-- Marketing: carousels, videos, voice-overs and links.
--
-- Run once in the Supabase SQL editor, after migration-marketing.sql. Safe
-- to re-run. Posts already in the table stay single graphics.

-- image | carousel | video
alter table marketing_posts add column if not exists format text not null default 'image';
-- [{"title": "...", "body": "...", "say": "..."}]: everything after the opening
-- one, which is the headline and subline. Carousel slides, or video scenes,
-- where "say" is what the narrator says.
alter table marketing_posts add column if not exists slides jsonb not null default '[]'::jsonb;
-- The page on atlantisutility.com it sends people to, as a path.
alter table marketing_posts add column if not exists link text not null default '/';
-- Who it is for, the problem and the outcome. For the approver, never published.
alter table marketing_posts add column if not exists angle text not null default '';

-- What the narrator says over a video's opening scene.
alter table marketing_posts add column if not exists voiceover text not null default '';

notify pgrst, 'reload schema';
