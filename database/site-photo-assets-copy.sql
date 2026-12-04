-- COPY-based import for SRCA website photos. Requires adjacent site-photo-assets.csv.
-- Project owner confirmed on 2026-12-03 that required individual/guardian consent is in place.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = 0;

CREATE TABLE IF NOT EXISTS public.site_photo_asset (
    photo_id uuid PRIMARY KEY,
    photo_name text NOT NULL,
    alt_text text NOT NULL CHECK (length(trim(alt_text)) BETWEEN 1 AND 250),
    caption text,
    jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 4 AND 5000000),
    publication_consent_confirmed boolean NOT NULL DEFAULT false,
    consent_confirmed_on date,
    consent_basis text,
    withdrawn_at timestamptz,
    CHECK (NOT publication_consent_confirmed OR
        (consent_confirmed_on IS NOT NULL AND consent_basis IS NOT NULL AND length(trim(consent_basis)) > 0))
);
CREATE TABLE IF NOT EXISTS public.site_photo_placement (
    page_slug text NOT NULL CHECK (page_slug IN ('home','about','work','education','basic-human-needs','job-creation')),
    section_key text NOT NULL,
    display_order integer NOT NULL CHECK (display_order >= 0),
    photo_id uuid NOT NULL REFERENCES public.site_photo_asset(photo_id) ON DELETE CASCADE,
    PRIMARY KEY (page_slug, section_key, display_order)
);
CREATE INDEX IF NOT EXISTS site_photo_placement_asset_idx
    ON public.site_photo_placement (photo_id);
CREATE INDEX IF NOT EXISTS site_photo_placement_page_idx
    ON public.site_photo_placement (page_slug, section_key, display_order);
GRANT SELECT ON public.site_photo_asset, public.site_photo_placement TO srca_app_role;

CREATE TEMP TABLE site_photo_asset_import (
    photo_id uuid NOT NULL,
    photo_name text NOT NULL,
    alt_text text NOT NULL,
    caption text,
    jpeg_base64 text NOT NULL,
    consent_basis text NOT NULL
) ON COMMIT DROP;

\copy site_photo_asset_import (photo_id, photo_name, alt_text, caption, jpeg_base64, consent_basis) FROM 'site-photo-assets.csv' WITH (FORMAT csv, HEADER true)

INSERT INTO public.site_photo_asset
    (photo_id, photo_name, alt_text, caption, jpeg, publication_consent_confirmed, consent_confirmed_on, consent_basis)
SELECT photo_id, photo_name, alt_text, caption, decode(jpeg_base64, 'base64'), true,
       DATE '2026-12-03', consent_basis
FROM site_photo_asset_import
ON CONFLICT (photo_id) DO NOTHING;

INSERT INTO public.site_photo_placement (page_slug, section_key, display_order, photo_id)
VALUES
    ('education', 'education-gallery', 0, 'e1e8400e-c522-5b8b-a19d-3322f2def535'),
    ('basic-human-needs', 'wash-gallery', 1, '9c4dee4a-6339-570d-a683-82aa935b6c19'),
    ('basic-human-needs', 'wash-gallery', 2, '01877d5a-361d-524f-bccc-062a31af514f'),
    ('about', 'about-gallery', 3, 'f708ebc3-0103-5ecc-b070-8fb456d671eb'),
    ('about', 'about-gallery', 4, '281666ef-4f3c-5615-9d40-3961daa099cb'),
    ('basic-human-needs', 'wash-gallery', 5, '76604d0e-3812-5664-a61f-88c86a53490f'),
    ('education', 'education-gallery', 6, 'af4b62a8-300b-517d-984a-f134cae3781f'),
    ('education', 'education-hero', 7, '7f3018b7-4e89-5704-9a6f-ca58b97d5f16'),
    ('education', 'education-gallery', 8, '01402f87-228b-5998-a7c1-7e555531a007'),
    ('about', 'about-gallery', 9, 'c3e7186b-edf3-5f2c-9ce5-001098437e0c'),
    ('basic-human-needs', 'home-repair-gallery', 10, '6f938c44-0737-558f-bd18-d400c23f1475'),
    ('basic-human-needs', 'home-repair-gallery', 11, '83c835d0-23d6-553c-b2f9-79aed19c0fe7'),
    ('basic-human-needs', 'home-repair-gallery', 12, '34488377-196e-5ae2-853d-39f3a150e708'),
    ('basic-human-needs', 'wash-gallery', 13, '41712f0c-4fa7-58b3-9c3e-2862db3c14b2'),
    ('education', 'education-gallery', 14, 'd1fac0c7-e181-561b-81eb-c4a29df06c34'),
    ('job-creation', 'job-gallery', 15, '4dc5bf94-a1c3-55be-a23e-38b0c72638c9'),
    ('job-creation', 'job-gallery', 16, 'eff6bd07-da26-590c-911d-b122544ab980'),
    ('job-creation', 'job-gallery', 17, '8ad09128-7d46-5604-a0dd-088450bc6310'),
    ('job-creation', 'job-gallery', 18, '859cac47-04af-50fe-801c-6a67899cf99e'),
    ('job-creation', 'job-gallery', 19, '64bc5b18-29e2-585e-89e7-e7b24e797d08'),
    ('job-creation', 'job-gallery', 20, 'd82d4a79-e95c-5c02-a5ba-f8c4476bf913'),
    ('job-creation', 'job-gallery', 21, '6783b5f8-eacf-570e-b9df-aebeb7b242e9'),
    ('job-creation', 'job-gallery', 22, 'a520e394-b082-5526-a26d-d9f554b44193'),
    ('job-creation', 'job-gallery', 23, '01a6e996-b8da-5de3-8cfc-3cf58322859d'),
    ('basic-human-needs', 'wash-gallery', 24, '1f75bba2-6521-517f-9d92-9f472745f678'),
    ('about', 'office-photo', 25, 'ca163a30-7fe9-5759-9eff-0c0c0d386126'),
    ('job-creation', 'business-hero', 26, '8bb6347b-7e09-5608-bd25-7413e636303a'),
    ('basic-human-needs', 'wash-hero', 27, '0a890d94-4059-5587-a270-4377ac1dbd4b'),
    ('basic-human-needs', 'wash-gallery', 28, '1be6aa78-5caf-5aeb-8f63-677c273876a0'),
    ('basic-human-needs', 'wash-gallery', 29, 'b1d7487e-ebd4-55ec-8f43-539dd60b6654'),
    ('basic-human-needs', 'wash-gallery', 30, 'd397f4f9-05ff-5364-94be-e971ac413a74'),
    ('basic-human-needs', 'wash-gallery', 31, '2c5d0741-3a37-57fc-8e20-06e544654d94'),
    ('basic-human-needs', 'wash-gallery', 32, 'b1b6b889-012f-5bab-8992-2289ed48cef2'),
    ('about', 'about-gallery', 33, '614a8bb0-1dd3-5ca4-8f7e-6fa185eb85bf'),
    ('basic-human-needs', 'wash-gallery', 34, 'a4018b63-a054-5e12-a84f-a7f6b8a1de83'),
    ('about', 'about-gallery', 35, '167f511e-42b9-5407-af31-f5a1f8451350'),
    ('basic-human-needs', 'wash-gallery', 36, 'f4bdea09-0db1-593a-82a0-0763a903f310'),
    ('basic-human-needs', 'wash-gallery', 37, '61ee6e4f-0a49-5b05-9da2-97e8243b5233'),
    ('job-creation', 'job-gallery', 38, '1a783563-e502-51b9-9046-a2b54129f75b'),
    ('basic-human-needs', 'wash-gallery', 39, '8eb9e746-e1ee-5469-83e2-d0fa37cd8501'),
    ('education', 'education-gallery', 40, 'e31e2592-15ab-59c3-ada4-729cbdc184a4'),
    ('home', 'hero-photo', 0, '614a8bb0-1dd3-5ca4-8f7e-6fa185eb85bf'),
    ('home', 'home-repair-photo', 0, '83c835d0-23d6-553c-b2f9-79aed19c0fe7'),
    ('home', 'workshop-photo', 0, '8bb6347b-7e09-5608-bd25-7413e636303a'),
    ('work', 'work-education-photo', 0, '01402f87-228b-5998-a7c1-7e555531a007'),
    ('work', 'work-needs-photo', 0, '0a890d94-4059-5587-a270-4377ac1dbd4b'),
    ('work', 'work-jobs-photo', 0, '8bb6347b-7e09-5608-bd25-7413e636303a')
ON CONFLICT (page_slug, section_key, display_order) DO UPDATE SET photo_id = EXCLUDED.photo_id;
COMMIT;
