// Solana wallets through the Solana Wallet Adapter (its React UI modal for choosing a wallet). Every
// Wallet Standard wallet (Phantom, Solflare, Backpack, …) is detected automatically, and Solana Mobile
// on phones. Flume needs three signatures from the wallet: the sign-in message, Pacifica's builder
// approval message, and Phoenix's delegation transaction.
import { createElement, useMemo, type ReactNode } from 'react';
import { WalletProvider, useWallet } from '@solana/wallet-adapter-react';
import { WalletModalProvider, useWalletModal } from '@solana/wallet-adapter-react-ui';
import { WalletReadyState } from '@solana/wallet-adapter-base';
import { VersionedTransaction } from '@solana/web3.js';
import { PhantomWalletAdapter } from '@solana/wallet-adapter-phantom';
import { SolflareWalletAdapter } from '@solana/wallet-adapter-solflare';

/** The adapter only logs a refused or failed connection; whoever is mid sign-in listens here to tell the user. */
export const walletErrors = { listener: null as ((e: Error) => void) | null };
/** Set once the user opens the wallet modal on this page: only then may a web wallet (Solflare's iframe) open. */
const userAsked = { on: false };

export function WalletProviders({ children }: { children: ReactNode }) {
  // Installed Wallet Standard wallets register themselves (and replace these when present). Listed here so
  // the modal always offers them: Phantom with its install link, Solflare also as its web wallet.
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  return createElement(WalletProvider, {
    wallets,
    // On load, reconnect only an installed extension, silently. A web wallet chosen on an earlier visit would
    // otherwise open its full-screen iframe on every page load; it opens once the user picks it in the modal.
    autoConnect: async (adapter: { readyState: WalletReadyState }) => userAsked.on || adapter.readyState === WalletReadyState.Installed,
    onError: (e: Error) => {
      console.warn('wallet:', e.message);
      walletErrors.listener?.(e);
    },
    children: createElement(WalletModalProvider, { children }),
  });
}

/** The connected wallet, the adapter's modal, and the two signing calls Flume uses. */
export function useFlumeWallet() {
  const w = useWallet();
  const modal = useWalletModal();
  const address = w.publicKey?.toBase58() ?? null;

  /** Refuse to sign with a different wallet than the one signed in. */
  const check = (expected?: string | null) => {
    if (!w.connected || !address) {
      userAsked.on = true;
      modal.setVisible(true);
      throw new Error('Connect the wallet you signed in with, then try again.');
    }
    if (expected && address !== expected) throw new Error('Connect the wallet you signed in with.');
  };

  return {
    address,
    connected: w.connected,
    connecting: w.connecting,
    walletName: w.wallet?.adapter.name ?? null,
    walletIcon: w.wallet?.adapter.icon ?? null, // the wallet's own logo, a data: URI
    /** False for a wallet picked in the modal that this browser does not have: the adapter never connects it. */
    ready: w.wallet?.readyState === WalletReadyState.Installed || w.wallet?.readyState === WalletReadyState.Loadable,
    unselect: () => w.select(null),
    openModal: () => {
      userAsked.on = true;
      modal.setVisible(true);
    },
    disconnect: () => w.disconnect().catch(() => {}),

    async signMessage(message: Uint8Array, expected?: string | null) {
      check(expected);
      if (!w.signMessage) throw new Error(`${w.wallet?.adapter.name ?? 'This wallet'} cannot sign messages. Use another wallet.`);
      return w.signMessage(message);
    },

    /** Sign Flume's unsigned legacy transaction; the message bytes stay exactly as built. */
    async signTransaction(wire: Uint8Array, expected?: string | null) {
      check(expected);
      if (!w.signTransaction) throw new Error(`${w.wallet?.adapter.name ?? 'This wallet'} cannot sign Solana transactions. Use another wallet.`);
      const signed = await w.signTransaction(VersionedTransaction.deserialize(wire));
      return signed.serialize();
    },
  };
}

export const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
