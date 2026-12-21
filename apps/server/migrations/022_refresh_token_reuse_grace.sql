-- Parallel requests can present the same refresh token moments after it was rotated.
-- Within this window that is treated as a race; zero keeps strict reuse detection.
ALTER TABLE oauth_applications
  ADD COLUMN refresh_token_reuse_grace_seconds integer NOT NULL DEFAULT 0
    CHECK (refresh_token_reuse_grace_seconds BETWEEN 0 AND 60);
