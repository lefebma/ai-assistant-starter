## What and why

<!-- One or two sentences. Link the card. -->

## Door

<!-- Pick one and delete the other. A one-way door also needs the marc-approved label, added once Marc says go (in chat is fine), never before. The proof bundle check fails the PR until this is filled in. -->

- [ ] Two-way door: rolls back with a revert plus a patch release (UI, copy, new commands, bug fixes, tests, docs).
- [ ] One-way door, Marc approves the merge: install and update path, sign-in relay or auth, secrets, managed AI key or billing, data migrations, hosted box upgrades, anything that sends, deletes, pays or publishes outside the owner's own systems. Which one: 

## Proof bundle

Done means proven. Paste the real output, not "tests pass".

- [ ] Typecheck, build and the full unit suite, with output
- [ ] Used it like a real user: web smoke (`npm run test:web-smoke`) or a screenshot or recording of the real flow
- [ ] Fresh-context review by an agent that did not build it. Findings fixed or answered:
- [ ] Second-model opinion, if the change touches a load-bearing surface
- [ ] CI green, read from the CI (all three operating systems), not assumed
- [ ] A reported bug has a test that failed first
- [ ] Umi port: opened or not needed (say why)
