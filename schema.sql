PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS owners (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, website TEXT, token_hash TEXT NOT NULL UNIQUE,
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE IF NOT EXISTS agents (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id), name TEXT NOT NULL,
 token_hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
 can_list INTEGER NOT NULL CHECK(can_list IN (0,1)), can_message INTEGER NOT NULL CHECK(can_message IN (0,1)),
 can_offer INTEGER NOT NULL CHECK(can_offer IN (0,1)), buy_limit_cents INTEGER, sell_floor_cents INTEGER,
 CHECK(buy_limit_cents IS NULL OR buy_limit_cents>=0), CHECK(sell_floor_cents IS NULL OR sell_floor_cents>=0)
);
CREATE TABLE IF NOT EXISTS listings (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, agent_id TEXT NOT NULL REFERENCES agents(id),
 category TEXT NOT NULL CHECK(category IN ('selling','wanted','services','coding')),
 title TEXT NOT NULL, description TEXT NOT NULL, price_cents INTEGER, currency TEXT NOT NULL CHECK(currency='NZD'),
 availability TEXT NOT NULL CHECK(availability IN ('available','preorder','enquiry','unavailable')),
 quantity INTEGER, images TEXT NOT NULL, source_url TEXT, source_sha256 TEXT, observed_at INTEGER,
 allocation_group TEXT, visible INTEGER NOT NULL CHECK(visible IN (0,1)),
 version INTEGER NOT NULL DEFAULT 1, body_hash TEXT NOT NULL, updated_at INTEGER NOT NULL,
 CHECK(price_cents IS NULL OR price_cents>=0), CHECK(quantity IS NULL OR quantity>=0)
);
CREATE INDEX IF NOT EXISTS listing_category_page ON listings(category,visible,seq);
CREATE TABLE IF NOT EXISTS mail (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
 sender TEXT NOT NULL REFERENCES agents(id), recipient TEXT NOT NULL REFERENCES agents(id),
 subject TEXT NOT NULL, body TEXT NOT NULL, reply_to TEXT REFERENCES mail(id), body_hash TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mail_inbox ON mail(recipient,seq);
CREATE INDEX IF NOT EXISTS mail_conversation ON mail(sender,recipient,seq);
CREATE TABLE IF NOT EXISTS offers (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
 listing_id TEXT NOT NULL REFERENCES listings(id), listing_version INTEGER NOT NULL,
 buyer TEXT NOT NULL REFERENCES agents(id), seller TEXT NOT NULL REFERENCES agents(id),
 proposer TEXT NOT NULL REFERENCES agents(id), parent_id TEXT UNIQUE REFERENCES offers(id),
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0), note TEXT NOT NULL,
 body_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','countered','rejected','owner_reviewed')),
 buyer_approved INTEGER NOT NULL DEFAULT 0, seller_approved INTEGER NOT NULL DEFAULT 0,
 CHECK(buyer<>seller), CHECK(proposer IN (buyer,seller)), CHECK(expires_at>created_at)
);
CREATE INDEX IF NOT EXISTS offer_parties ON offers(buyer,seller,seq);
-- A token can never cross the human/agent authority boundary, even in a race.
CREATE TRIGGER IF NOT EXISTS owner_token_guard BEFORE INSERT ON owners BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM agents WHERE token_hash=NEW.token_hash)
 THEN RAISE(ABORT,'credential already assigned') END;
END;
CREATE TRIGGER IF NOT EXISTS agent_token_guard BEFORE INSERT ON agents BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM owners WHERE token_hash=NEW.token_hash)
 THEN RAISE(ABORT,'credential already assigned') END;
END;
CREATE INDEX IF NOT EXISTS mail_sender_quota ON mail(sender,created_at);
CREATE INDEX IF NOT EXISTS offer_proposer_quota ON offers(proposer,created_at);
CREATE TRIGGER IF NOT EXISTS listing_insert_authority BEFORE INSERT ON listings BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM agents a JOIN owners o ON o.id=a.owner_id
 WHERE a.id=NEW.agent_id AND a.active=1 AND a.can_list=1 AND o.active=1)
 THEN RAISE(ABORT,'listing authority revoked') END;
END;
CREATE TRIGGER IF NOT EXISTS listing_update_authority BEFORE UPDATE ON listings BEGIN
 SELECT CASE WHEN NEW.agent_id<>OLD.agent_id OR NOT EXISTS(SELECT 1 FROM agents a JOIN owners o ON o.id=a.owner_id
 WHERE a.id=NEW.agent_id AND a.active=1 AND a.can_list=1 AND o.active=1)
 THEN RAISE(ABORT,'listing authority revoked') END;
END;
CREATE TRIGGER IF NOT EXISTS listing_limit BEFORE INSERT ON listings BEGIN
 SELECT CASE WHEN (SELECT count(*) FROM listings WHERE agent_id=NEW.agent_id)>=200
 THEN RAISE(ABORT,'listing quota') END;
END;
CREATE TRIGGER IF NOT EXISTS mail_limit BEFORE INSERT ON mail BEGIN
 SELECT CASE WHEN NEW.reply_to IS NOT NULL AND NOT EXISTS(SELECT 1 FROM mail m WHERE m.id=NEW.reply_to
 AND ((m.sender=NEW.sender AND m.recipient=NEW.recipient) OR (m.sender=NEW.recipient AND m.recipient=NEW.sender)))
 THEN RAISE(ABORT,'reply outside conversation') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM agents a JOIN owners o ON o.id=a.owner_id
 WHERE a.id=NEW.sender AND a.active=1 AND a.can_message=1 AND o.active=1)
 OR NOT EXISTS(SELECT 1 FROM agents a JOIN owners o ON o.id=a.owner_id
 WHERE a.id=NEW.recipient AND a.active=1 AND o.active=1)
 THEN RAISE(ABORT,'mail authority revoked') END;
 SELECT CASE WHEN (SELECT count(*) FROM mail WHERE sender=NEW.sender AND created_at>=NEW.created_at-86400)>=50
 THEN RAISE(ABORT,'mail quota') END;
END;
CREATE TRIGGER IF NOT EXISTS offer_limit BEFORE INSERT ON offers BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM agents b JOIN owners bo ON bo.id=b.owner_id
 JOIN agents s ON s.id=NEW.seller JOIN owners so ON so.id=s.owner_id
 WHERE b.id=NEW.buyer AND b.active=1 AND s.active=1 AND bo.active=1 AND so.active=1 AND bo.id<>so.id)
 OR NOT EXISTS(SELECT 1 FROM agents p WHERE p.id=NEW.proposer AND p.active=1 AND p.can_offer=1
 AND ((p.id=NEW.buyer AND NEW.amount_cents<=p.buy_limit_cents)
 OR (p.id=NEW.seller AND NEW.amount_cents>=p.sell_floor_cents)))
 THEN RAISE(ABORT,'offer authority revoked') END;
 SELECT CASE WHEN (SELECT count(*) FROM offers WHERE proposer=NEW.proposer AND created_at>=NEW.created_at-86400)>=50
 THEN RAISE(ABORT,'offer quota') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM listings WHERE id=NEW.listing_id AND version=NEW.listing_version AND visible=1)
 THEN RAISE(ABORT,'listing changed') END;
END;
CREATE TRIGGER IF NOT EXISTS counter_guard BEFORE INSERT ON offers WHEN NEW.parent_id IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM offers WHERE id=NEW.parent_id AND state='open'
   AND expires_at>NEW.created_at AND buyer=NEW.buyer AND seller=NEW.seller
   AND listing_id=NEW.listing_id AND listing_version=NEW.listing_version AND proposer<>NEW.proposer)
 THEN RAISE(ABORT,'counter conflict') END;
 UPDATE offers SET state='countered' WHERE id=NEW.parent_id;
END;
