-- Synthetic data only. No production exports, credentials or external destinations.
-- Stable reserved ids make shared/global/inactive/legacy boundaries reproducible.
INSERT INTO networks (id,name) VALUES (9101,'Fixture network');
INSERT INTO sources (id,name,type,s2s_postback) VALUES
  (9101,'Fixture source','manual','http://127.0.0.1:8811/__fixture/receiver?subid={subid}');
INSERT INTO offers (id,name,url,network_id,payout) VALUES
  (9101,'Fixture offer','http://127.0.0.1:8811/__fixture/offer','9101',1),
  (9102,'Fixture alternative','http://127.0.0.1:8811/__fixture/alternative','9101',2);
INSERT INTO campaigns (id,name,default_offer_id,default_source_id,alias) VALUES
  (9101,'Fixture campaign A','9101','9101','fixture-a'),
  (9102,'Fixture campaign B','9102','9101','fixture-b');
INSERT INTO landings (id,name,html,type) VALUES
  (9101,'Fixture landing','<!doctype html><title>Fixture landing</title><a href="{offer}">Continue</a>','local');
INSERT INTO flows (id,campaign_id,name,offer_id,landing_id,state,legacy_id,landing_offer_mode) VALUES
  (9101,'9101','Fixture shared flow','9101','9101','active',NULL,'paired'),
  (9102,NULL,'Fixture global flow','9101','9101','active',NULL,'paired'),
  (9103,'9101','Fixture inactive flow','9102','9101','inactive',NULL,'independent'),
  (9104,'9102','Fixture legacy flow','9102','9101','active','fixture-legacy-flow','paired');
INSERT INTO campaign_flows (campaign_id,flow_id,state,position) VALUES
  ('9101','9101','active',0),('9102','9101','active',0),
  ('9101','9103','inactive',1),('9102','9104','active',1);
INSERT INTO flow_schema_rows (flow_id,offer_id,landing_id,weight,position) VALUES
  (9101,'9101','9101',75,0),(9101,'9102','9101',25,1),
  (9102,'9101','9101',100,0),(9104,'9102','9101',100,0);
INSERT INTO flow_landing_pool (flow_id,landing_id) VALUES (9103,9101);
INSERT INTO flow_offer_pool (flow_id,offer_id) VALUES (9103,9102);
CREATE TABLE local_fixture_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Migration and trigger timestamps are runtime metadata; synthetic entity values are fixed.
