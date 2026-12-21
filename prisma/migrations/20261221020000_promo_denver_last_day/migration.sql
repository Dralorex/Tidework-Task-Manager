-- Older codes stored the last redeem day as 23:59:59.999 UTC.
-- Move those to the end of that same calendar day in Denver.
UPDATE "PromoCode"
SET "expiresAt" = (
  (
    (("expiresAt" AT TIME ZONE 'UTC')::date + TIME '23:59:59.999')
    AT TIME ZONE 'America/Denver'
  ) AT TIME ZONE 'UTC'
)
WHERE "expiresAt" IS NOT NULL
  AND (("expiresAt" AT TIME ZONE 'UTC')::time = TIME '23:59:59.999');
