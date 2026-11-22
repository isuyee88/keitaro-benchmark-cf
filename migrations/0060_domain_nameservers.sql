-- NS targets from an exact-owner Cloudflare 1.1.1.1 DoH answer. NULL means no NS evidence.
ALTER TABLE domains ADD COLUMN dns_nameservers TEXT;
