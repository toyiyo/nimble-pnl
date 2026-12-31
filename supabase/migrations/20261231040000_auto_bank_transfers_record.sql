-- This migration has no effect. It once set the mode of one restaurant of one install.
-- The file stays, because the installs that ran it keep its number in their history.
-- Now each install keeps its modes in its own database: docs/FEATURE_RELEASES.md.
SELECT 1;
