// The delegate transaction check: a wallet may add Lighthouse assertions and its own priority fee, nothing else.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameIntent, sdk } from '../server/venues/phoenix-live.ts';

test('wallet-added checks and fees pass; a changed instruction or fee payer does not', async () => {
  const { kit } = await sdk();
  const A = (s: string) => kit.address(s);
  const wallet = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T';
  const delegate = 'BPFLoaderUpgradeab1e11111111111111111111111';
  const ix = (program: string, data: number[], accounts: string[] = []) => ({
    programAddress: A(program),
    accounts: accounts.map((a, i) => ({ address: A(a), role: i === 0 ? kit.AccountRole.WRITABLE_SIGNER : kit.AccountRole.READONLY })),
    data: Uint8Array.from(data),
  });
  const bh = { blockhash: kit.blockhash('EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N'), lastValidBlockHeight: 1n };
  const msg = (payer: string, ixs: any[]) =>
    new Uint8Array(kit.compileTransaction(kit.pipe(kit.createTransactionMessage({ version: 'legacy' }), (m: any) => kit.setTransactionMessageFeePayer(A(payer), m), (m: any) => kit.setTransactionMessageLifetimeUsingBlockhash(bh, m), (m: any) => kit.appendTransactionMessageInstructions(ixs, m))).messageBytes);
  const cu = (price: number) => ix('ComputeBudget111111111111111111111111111111', [3, price, 0, 0, 0, 0, 0, 0, 0]);
  const delegateIx = (to: string) => ix('11111111111111111111111111111111', [7, 1], [wallet, to]);

  const built = msg(wallet, [cu(1), delegateIx(delegate)]);
  assert.equal(await sameIntent(built, built), true);
  const phantom = msg(wallet, [cu(9), delegateIx(delegate), ix('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', [1, 2, 3], [wallet])]);
  assert.equal(await sameIntent(built, phantom), true);
  assert.equal(await sameIntent(built, msg(wallet, [cu(1), delegateIx(wallet)])), false); // another authority
  assert.equal(await sameIntent(built, msg(wallet, [cu(1), delegateIx(delegate), delegateIx(delegate)])), false); // an extra instruction
  assert.equal(await sameIntent(built, msg(delegate, [cu(1), delegateIx(delegate)])), false); // another fee payer
  assert.equal(await sameIntent(built, Uint8Array.from([1, 2, 3])), false); // unreadable
});
