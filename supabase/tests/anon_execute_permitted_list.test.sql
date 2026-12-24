-- A guard for new functions: anon can execute a SECURITY DEFINER function of
-- the schema `public` only if the function is on the permitted list below.
--
-- A new SECURITY DEFINER function fails this test until its migration has the
-- line:
--   REVOKE EXECUTE ON FUNCTION public.<name>(<args>) FROM PUBLIC, anon;
--
-- The list is the state on 2026-12-25. Add a function to it only when a visitor with no session needs it. The
-- list holds md5 fingerprints of the signature. The failure output shows the
-- signature and the fingerprint. Trigger functions are not in the check,
-- because the API cannot call them.
BEGIN;
SELECT plan(2);

CREATE TEMP TABLE permitted (fingerprint text PRIMARY KEY);
INSERT INTO permitted VALUES
  ('0907acbed46e46735bef5da646849673'), ('0d5fac3290fdc3c9d34b18f4cd35f6d0'),
  ('0dda22d00e77ceb892aa0dc776ca8fa4'), ('10c632bda74189c0779e609965b055af'),
  ('1ccd5e592b2025c417ec5cb2f051c392'), ('20bdbbe8a75c79d2e998f5a9a85b47d1'),
  ('247434a76cc0d8836f2b574bb92b0896'), ('2536724114db7e542051e5526be8a27d'),
  ('2785ab25fa5257f56ff4c6d88b51b0f9'), ('2bbb593ab57795a11cc3032c01dce334'),
  ('30582ae5da55e6ab38cfc9a707b4261d'), ('3624be0906d61e102c551fe578f13857'),
  ('370490d1ddd0c5110da080d3ea700260'), ('3c69d2fe90c1ed13f0f395ac9eab3a29'),
  ('430c2e81f8d64e055bd0acb94d9063c2'), ('44f13a2ba9d8fc2ca61e8ecedab5ab5c'),
  ('45860015d0fd219ac757441b6c7e6a35'), ('484d5be94c67debfcfa50d4456999b75'),
  ('49e6627a2206b7aeb9e5003db4c00673'), ('4bc879757b9b8b82b506e8883403415a'),
  ('4cb0294b6e11fc067b84f22694ff0ce4'), ('4d5c10dcb619b1f464d9183c817d47e6'),
  ('4f1580c135d5ac5128aa73f22597b2f6'), ('52f16fcaaf5f2b40b5e44263ffec1412'),
  ('52ff9f2a192249ae6a8c5291e485faaa'), ('55c0e52b716f295dc101df4aeb8eb915'),
  ('5a8f2949691e46c4ac00ab00852e089d'), ('5adf780e17335371f1cd87e36393fcca'),
  ('5ec3434b3825b3b04c7ade7d10ea626a'), ('609409cbf5133bf07b8fef69d4f66516'),
  ('6867f1398361602641e1b51ccf6bcaf7'), ('68dc0891f80bfa0198c58b68677897ec'),
  ('6fa5a4e6dc9f92e3d0b6c02b217baf02'), ('7400b14bd183a12f9d696e71ccec871d'),
  ('761fd2f5ec52233946c0c24736cc1596'), ('78a4615ec5a397115965b2ab77560a20'),
  ('7c312a0ed32a043ef8372fa16f0cf74f'), ('7cd366ba66c7d1feddd25e67d1195c41'),
  ('8017391ae2da7b252737d401287118ef'), ('8039ce776946a60c1698f2effb6cf880'),
  ('84b7b7427e9eedd9d6f2ef26f6e146c0'), ('87d50d595277c09fd44deb3597d2da6a'),
  ('895713f41327b7ff81761cac094e9386'), ('8a744cc0eaf8b0cde30e0f36de3681da'),
  ('8cc8c440dfc691348291662f84704d12'), ('8e3f7a4fbd6be903ad7e4aabde437e95'),
  ('8f61c5bfbe14ad4969411f445f8fbd2f'), ('9708b6b60b0c0061eb8d10b6ecd16261'),
  ('993ff7698c373b4fbb7d7d85cc45f71f'), ('9bdd4ed6fda05f05806fa925ef82653b'),
  ('9cbb4aa757fe205bb8396ce215da36f6'), ('9fabc0711d196aff5942e638b111c857'),
  ('a01121bdadff73f661d350f76b66429b'), ('a14bbecbf81f826beec53cc5a2364469'),
  ('a3de04f6e6a591e3ef0113cdb5edd13e'), ('aa01c5cac9cbc989fbfcbd419adf349c'),
  ('ac88b179963d1d0baa0cc04a18eddfdb'), ('b0d6d05065c857a5d3d1e60ccf709dd6'),
  ('b500582f7130ed9bc62467f8451f716b'), ('b655e7b5803ad2431d4bcdb1742e5baa'),
  ('bbcf1b11ee522ffe69ac91ae7f7a98ff'), ('bcdeb732e8bd055cd170b216b0b7bc81'),
  ('c35f64e4076631e52e7c5f19d9a73b31'), ('c55da7ebbfdaecefe407524e87e8011b'),
  ('c8598d3a60c9e45d3004d1bb132fecb4'), ('c87aab0f8391d05d0a810e13e5da448d'),
  ('c9228fb3e1ff612bac1fcdfb731a739e'), ('caa62a35aacf71605340e8d10a21c5d7'),
  ('ccc638a7f69b66ca0606ea150d315b79'), ('ce90cf32177ab5575c670973d5c3aa51'),
  ('d29a82a913d377507afc1fa2a6cff1bd'), ('d5ce108c529d68cd0403a224a5fcc53d'),
  ('d62154303aa0e1438feb53504848328a'), ('d95efac612446b9238d289ce25e60a9e'),
  ('da1dd1312f3be23a2e458d65253e7475'), ('ddc8e5dd528a50f4ce5fc2b2248c13a7'),
  ('dee4146a16ad4104d5c6b8ae811b87b9'), ('e29fc13eee8ef38af0c35b3dfb609a28'),
  ('e2ca014ec8a4ea97ecfb6ba51f231723'), ('e302cddab55a32068085bb7ff2873422'),
  ('e411cdac751694558331dc8d5eb66643'), ('ec0c78642caaeab1e454e1eeab83b84a'),
  ('f408755483f9eef5e005f7a309b5dcbd'), ('f828f62f556ab253f99fccab09d1b898'),
  ('fd18026e939c988f449001117dbae45b');

CREATE TEMP TABLE anon_executes AS
SELECT p.oid::regprocedure::text AS signature, md5(p.oid::regprocedure::text) AS fingerprint
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace
  AND p.prosecdef
  AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
  AND has_function_privilege('anon', p.oid, 'EXECUTE');

SELECT is(
  (SELECT string_agg(signature || ' ' || fingerprint, E'\n' ORDER BY signature)
   FROM anon_executes WHERE fingerprint NOT IN (SELECT fingerprint FROM permitted)),
  NULL,
  'each SECURITY DEFINER function that anon can execute is on the permitted list');

SELECT is(
  (SELECT string_agg(fingerprint, E'\n' ORDER BY fingerprint)
   FROM permitted WHERE fingerprint NOT IN (SELECT fingerprint FROM anon_executes)),
  NULL,
  'the permitted list has no old entry');

SELECT * FROM finish();
ROLLBACK;
