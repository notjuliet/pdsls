import { Client, ClientResponseError, ok, simpleFetchHandler } from "@atcute/client";
import { P256PrivateKeyExportable } from "@atcute/crypto";
import type { DidDocument } from "@atcute/identity";
import type { DidDocumentResolver } from "@atcute/identity-resolver";
import {
  type AtprotoDid,
  type Did,
  formatSpaceRef,
  type GenericUri,
  isSpaceRef,
  type Nsid,
  type RecordKey,
  type SpaceRef,
} from "@atcute/lexicons/syntax";
import type { OAuthUserAgent } from "@atcute/oauth-browser-client";
import { SpaceKemError, SpaceMacError, SpaceRepoVerificationError } from "@atcute/space";
import {
  credentialHeaders,
  delegationTokenProviderFromClient,
  XrpcSpaceCredentialResolver,
} from "@atcute/space-client/credentials";
import {
  FailedSpaceCredentialResolutionError,
  SpaceAccessDeniedError,
  SpaceBlobCidMismatchError,
  SpaceDelegationError,
  SpaceDeletedError,
  SpaceHostResolutionError,
  SpaceRepoUnavailableError,
  SpaceSuspendedError,
  SpaceTokenRejectedError,
} from "@atcute/space-client/errors";
import { SpaceReader } from "@atcute/space-client/reader";
import { formatMacRequest, MAC_REQUEST_HEADER, RECORD_MAC_PROFILE } from "@atcute/space/mac";

import type { JSONType } from "../components/json";
import { didDocCache, didDocumentResolver, getPDS } from "./api";
import { xrpcErrorMessage } from "./xrpc-error.js";

export interface SpaceView {
  uri: string;
}

export interface SpaceRecord {
  collection: string;
  rkey: string;
  cid: string;
  value?: JSONType;
}

export interface SpaceRepo {
  did: string;
  rev: string;
}

/**
 * A space's policy, which decides who may read and write in it. The PDS supports three:
 * personal (only the owner), member (a member list, optionally public), and managed (an app
 * decides). Any other `$type` is shown but can't be edited.
 */
export type SpacePolicy =
  | { kind: "personal" }
  | {
      kind: "member";
      publicRead: boolean;
      publicWrite: boolean;
      /** OAuth client IDs that may read; any app may when unset. */
      allowedApps?: string[];
      publishPolicy: boolean;
      publishMembers: boolean;
    }
  | { kind: "managed"; managingApp: string; publishPolicy: boolean }
  | { kind: "unknown"; type: string };

export type NewSpacePolicy = Exclude<SpacePolicy, { kind: "unknown" }>;

export interface SpaceInfo {
  uri: string;
  policy: SpacePolicy;
}

interface CreateSpaceOptions {
  type: string;
  skey?: string;
  policy: NewSpacePolicy;
}

export interface CreateSpaceResult {
  uri: string;
}

export interface SpaceMember {
  did: string;
  read: boolean;
  write: boolean;
}

interface ListSpacesResult {
  cursor?: string;
  spaces: SpaceView[];
}

interface ListSpaceRecordsResult {
  cursor?: string;
  records: SpaceRecord[];
}

interface ListSpaceBlobsResult {
  cursor?: string;
  cids: string[];
}

interface ListSpaceReposResult {
  cursor?: string;
  repos: SpaceRepo[];
}

interface ListSpaceMembersResult {
  cursor?: string;
  members: SpaceMember[];
}

export interface GetSpaceRecordResult {
  uri: string;
  cid: string;
  value: JSONType;
  /**
   * Whether the record's MAC shows it came from the author's repo host, and its content matches
   * its CID. A record that fails is still shown, with the reason in `verifyError`.
   */
  verified: boolean;
  verifyError?: string;
}

export interface SpaceRecordWriteResult {
  uri: string;
  cid: string;
  validationStatus?: string;
}

interface ParsedSpaceUri {
  authority: string;
  type: string;
  skey: string;
}

const STAR_TYPE = "application/vnd.dasl.star";

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Parses a space reference, `at:space/{authority}/{type}/{skey}`. The form used earlier in the
 * alpha, `at://{authority}/space/{type}/{skey}`, is read too, since older hosts still return it.
 */
export const parseSpaceUri = (uri: string): ParsedSpaceUri | undefined => {
  const match =
    /^at:space\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri) ??
    /^at:\/\/([^/]+)\/space\/([^/]+)\/([^/]+)$/.exec(uri);
  if (!match) return;
  return { authority: match[1], type: match[2], skey: match[3] };
};

const toSpaceRef = (space: string): SpaceRef => {
  const parsed = parseSpaceUri(space);
  const ref =
    parsed &&
    formatSpaceRef(parsed.authority as Did, parsed.type as Nsid, parsed.skey as RecordKey);
  if (!ref || !isSpaceRef(ref)) throw new Error("Invalid Space reference");
  return ref;
};

// Errors, worded for the user.

const VERIFICATION_ERRORS = [SpaceMacError, SpaceRepoVerificationError, SpaceKemError];

/** Whether a read failed because what came back couldn't be verified, rather than not coming. */
const isVerificationError = (err: unknown) =>
  VERIFICATION_ERRORS.some((type) => err instanceof type) ||
  (err instanceof SpaceHostResolutionError &&
    (err.reason === "no_kem_key" || err.reason === "invalid_kem_key"));

const describeVerificationError = (err: unknown) => {
  if (err instanceof SpaceHostResolutionError) {
    return err.reason === "no_kem_key"
      ? "The author's account doesn't publish a key to check Space data with"
      : "The author's account publishes an invalid key to check Space data with";
  }
  return err instanceof Error ? err.message : String(err);
};

/** The reason for a failure that came with one, e.g. what a network error said. */
const withCause = (message: string, err: Error) => {
  const cause = err.cause === undefined ? undefined : readableError(err.cause);
  return cause instanceof Error && cause.message ? `${message}: ${cause.message}` : message;
};

const readableError = (err: unknown): unknown => {
  const message = (() => {
    if (err instanceof ClientResponseError) {
      return xrpcErrorMessage({
        status: err.status,
        headers: err.headers,
        data: { error: err.error, message: err.description },
      });
    }
    if (err instanceof SpaceDeletedError) return "This Space has been deleted";
    if (err instanceof SpaceAccessDeniedError) {
      return err.reason === "app_not_authorized"
        ? "This Space only lets approved apps in"
        : // Authorities may say a space doesn't exist to accounts they don't let in, so as not
          // to reveal it.
          "This Space doesn't exist, or you don't have access to it";
    }
    if (err instanceof SpaceSuspendedError) {
      return {
        takendown: "This Space's owner has been taken down",
        deactivated: "This Space's owner has deactivated their account",
        suspended: "This Space's owner has been suspended",
      }[err.reason];
    }
    if (err instanceof SpaceTokenRejectedError) {
      return err.tokenType === "delegation"
        ? "The Space host didn't accept your PDS's delegation token"
        : "This Space only lets attested apps in";
    }
    if (err instanceof SpaceDelegationError) {
      return withCause("Your PDS couldn't vouch for you to this Space", err);
    }
    if (err instanceof FailedSpaceCredentialResolutionError) {
      return withCause("Couldn't get access to this Space", err);
    }
    if (err instanceof SpaceHostResolutionError) {
      return err.reason === "no_pds"
        ? "The account doesn't publish a PDS"
        : err.reason === "invalid_pds"
          ? "The account publishes an invalid PDS address"
          : describeVerificationError(err);
    }
    if (err instanceof SpaceRepoUnavailableError) {
      return {
        not_found: "This account has no repo on its PDS",
        space_not_found: "This account's PDS doesn't know this Space",
        takendown: "This account has been taken down",
        deactivated: "This account is deactivated",
        suspended: "This account is suspended",
      }[err.reason];
    }
    if (err instanceof SpaceBlobCidMismatchError) return "The blob doesn't match its CID";
    if (VERIFICATION_ERRORS.some((type) => err instanceof type)) {
      return `Couldn't verify what the host sent: ${(err as Error).message}`;
    }
  })();
  return message ? new Error(message, { cause: err }) : err;
};

/** Runs a request, rethrowing what fails as an error worded for the user. */
const call = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    throw readableError(err);
  }
};

// Credentials and readers.

/**
 * DID documents for atcute's Space reader and credential resolver, from the same cache as the
 * rest of the app. They ask with `noCache` when a key may have been rotated.
 */
const pendingDocuments = new Map<string, Promise<DidDocument>>();
const spaceDidResolver: DidDocumentResolver = {
  resolve: (did, options) => {
    if (!options?.noCache && didDocCache[did]) return Promise.resolve(didDocCache[did]);
    let pending = options?.noCache ? undefined : pendingDocuments.get(did);
    if (!pending) {
      pending = didDocumentResolver().resolve(did as AtprotoDid, options);
      pendingDocuments.set(did, pending);
      void pending
        .then((document) => (didDocCache[did] = document))
        .catch(() => {})
        .finally(() => {
          if (pendingDocuments.get(did) === pending) pendingDocuments.delete(did);
        });
    }
    return pending;
  },
};

/** Each account's Space credentials, which are kept until they're due for renewal. */
const accounts = new Map<
  string,
  { auth: OAuthUserAgent; credentials: XrpcSpaceCredentialResolver }
>();

const credentialsFor = (auth: OAuthUserAgent) => {
  let account = accounts.get(auth.sub);
  if (account?.auth !== auth) {
    account = {
      auth,
      credentials: new XrpcSpaceCredentialResolver({
        didResolver: spaceDidResolver,
        delegationTokenProvider: delegationTokenProviderFromClient(new Client({ handler: auth })),
      }),
    };
    accounts.set(auth.sub, account);
  }
  return account.credentials;
};

export const clearSpaceCredentials = (did: string) => {
  accounts.delete(did);
};

/** Drops credentials for a space whose policy or members changed, as they may no longer apply. */
const evictSpace = (space: SpaceRef) => {
  for (const { credentials } of accounts.values()) credentials.evict(space);
};

const readerFor = (auth: OAuthUserAgent, space: string, fetch?: typeof globalThis.fetch) =>
  new SpaceReader({
    space: toSpaceRef(space),
    credentialResolver: credentialsFor(auth),
    didResolver: spaceDidResolver,
    fetch,
  });

const pdsClient = (auth: OAuthUserAgent) => new Client({ handler: auth });

// Policies.

const POLICY_TYPES = {
  personal: "com.atproto.personalspace.policy",
  member: "com.atproto.memberspace.policy",
  managed: "com.atproto.managedspace.policy",
} as const;

const parseSpacePolicy = (value: unknown): SpacePolicy => {
  if (!isObject(value) || typeof value.$type !== "string") {
    throw new Error("The Space authority returned an invalid policy");
  }

  switch (value.$type) {
    case POLICY_TYPES.personal:
      return { kind: "personal" };
    case POLICY_TYPES.member: {
      const allowedApps = value.allowedApps;
      if (
        allowedApps !== undefined &&
        (!Array.isArray(allowedApps) || !allowedApps.every((app) => typeof app === "string"))
      ) {
        throw new Error("The Space authority returned an invalid app allow list");
      }
      return {
        kind: "member",
        publicRead: value.publicRead === true,
        publicWrite: value.publicWrite === true,
        allowedApps,
        publishPolicy: value.publishPolicy === true,
        publishMembers: value.publishMembers === true,
      };
    }
    case POLICY_TYPES.managed:
      if (typeof value.managingApp !== "string") {
        throw new Error("The Space authority returned an invalid managing app");
      }
      return {
        kind: "managed",
        managingApp: value.managingApp,
        publishPolicy: value.publishPolicy === true,
      };
    default:
      return { kind: "unknown", type: value.$type };
  }
};

const encodeSpacePolicy = (policy: NewSpacePolicy) => {
  switch (policy.kind) {
    case "personal":
      return { $type: POLICY_TYPES.personal };
    case "member":
      return {
        $type: POLICY_TYPES.member,
        publicRead: policy.publicRead,
        publicWrite: policy.publicWrite,
        // Omitted rather than empty: an unset list lets any app read.
        ...(policy.allowedApps ? { allowedApps: policy.allowedApps as GenericUri[] } : {}),
        publishPolicy: policy.publishPolicy,
        publishMembers: policy.publishMembers,
      };
    case "managed":
      return {
        $type: POLICY_TYPES.managed,
        managingApp: policy.managingApp,
        publishPolicy: policy.publishPolicy,
      };
  }
};

const assertSpaceAuthority = (auth: OAuthUserAgent, space: string, action: string) => {
  const parsed = parseSpaceUri(space);
  if (!parsed) throw new Error("Invalid Space reference");
  if (parsed.authority !== auth.sub) {
    throw new Error(`Only the Space authority can ${action} this Space`);
  }
};

// Managing spaces, on the account's own PDS.

export const createSpace = (
  auth: OAuthUserAgent,
  options: CreateSpaceOptions,
): Promise<CreateSpaceResult> =>
  call(async () => {
    const data = await ok(
      pdsClient(auth).post("com.atproto.space.createSpace", {
        input: {
          spaceType: options.type as Nsid,
          skey: options.skey as RecordKey | undefined,
          policy: encodeSpacePolicy(options.policy),
        },
      }),
    );
    if (!parseSpaceUri(data.space)) {
      throw new Error("The PDS returned an invalid Space creation response");
    }
    evictSpace(toSpaceRef(data.space));
    return { uri: data.space };
  });

/** Replaces the space's policy as a whole; a different kind discards the old one's member list. */
export const updateSpace = (
  auth: OAuthUserAgent,
  space: string,
  policy: NewSpacePolicy,
): Promise<void> =>
  call(async () => {
    assertSpaceAuthority(auth, space, "configure");
    const ref = toSpaceRef(space);
    await ok(
      pdsClient(auth).post("com.atproto.space.updateSpace", {
        input: { space: ref, policy: encodeSpacePolicy(policy) },
        as: null,
      }),
    );
    evictSpace(ref);
  });

export const deleteSpace = (auth: OAuthUserAgent, space: string): Promise<void> =>
  call(async () => {
    assertSpaceAuthority(auth, space, "delete");
    const ref = toSpaceRef(space);
    await ok(
      pdsClient(auth).post("com.atproto.space.deleteSpace", { input: { space: ref }, as: null }),
    );
    evictSpace(ref);
  });

export const putSpaceMember = (
  auth: OAuthUserAgent,
  space: string,
  member: SpaceMember,
): Promise<void> =>
  call(async () => {
    assertSpaceAuthority(auth, space, "manage members of");
    const ref = toSpaceRef(space);
    await ok(
      pdsClient(auth).post("com.atproto.memberspace.putMembers", {
        input: {
          space: ref,
          members: [{ did: member.did as Did, read: member.read, write: member.write }],
        },
        as: null,
      }),
    );
    evictSpace(ref);
  });

export const removeSpaceMember = (
  auth: OAuthUserAgent,
  space: string,
  did: string,
): Promise<void> =>
  call(async () => {
    assertSpaceAuthority(auth, space, "remove members from");
    const ref = toSpaceRef(space);
    await ok(
      pdsClient(auth).post("com.atproto.memberspace.removeMembers", {
        input: { space: ref, dids: [did as Did] },
        as: null,
      }),
    );
    evictSpace(ref);
  });

/**
 * A space's policy. Only its owner can ask for it directly; anyone else sees it only if the owner
 * publishes it, as a `com.atproto.space.policy` record in their own repo in the space.
 */
export const getSpaceInfo = (auth: OAuthUserAgent, space: string): Promise<SpaceInfo | undefined> =>
  call(async () => {
    const ref = toSpaceRef(space);
    const authority = parseSpaceUri(ref)!.authority;

    let policy: unknown;
    try {
      if (authority === auth.sub) {
        const data = await ok(
          pdsClient(auth).get("com.atproto.space.getSpace", { params: { space: ref } }),
        );
        if (toSpaceRef(data.space) !== ref) {
          throw new Error("The Space authority returned an invalid Space response");
        }
        policy = data.policy;
      } else {
        const record = await readSpaceRecord(
          auth,
          ref,
          authority,
          "com.atproto.space.policy",
          "self",
        );
        if (!record) return undefined;
        policy = isObject(record.value) ? record.value.policy : undefined;
      }
    } catch (err) {
      const unpublished =
        (err instanceof ClientResponseError &&
          (err.status === 404 ||
            err.error === "SpaceNotFound" ||
            err.error === "XRPCNotSupported" ||
            err.error === "MethodNotImplemented")) ||
        (err instanceof SpaceRepoUnavailableError &&
          (err.reason === "not_found" || err.reason === "space_not_found"));
      if (unpublished) return undefined;
      throw err;
    }

    return { uri: space, policy: parseSpacePolicy(policy) };
  });

export const listSpaceMembers = (
  auth: OAuthUserAgent,
  space: string,
  options: { cursor?: string; limit?: number } = {},
): Promise<ListSpaceMembersResult> =>
  call(async () => {
    const limit = options.limit ?? 100;
    const data = await ok(
      pdsClient(auth).get("com.atproto.memberspace.listMembers", {
        params: { space: toSpaceRef(space), cursor: options.cursor, limit },
      }),
    );
    return {
      // The alpha server can return the final member as a cursor even when the
      // page is already exhausted.
      cursor: data.members.length >= limit ? data.cursor : undefined,
      members: data.members.map((member) => ({
        did: member.did,
        read: member.read,
        write: member.write,
      })),
    };
  });

export const listSpaces = (
  auth: OAuthUserAgent,
  options: { cursor?: string; limit?: number } = {},
): Promise<ListSpacesResult> =>
  call(async () => {
    const data = await ok(
      pdsClient(auth).get("com.atproto.space.listSpaces", {
        params: { cursor: options.cursor, limit: options.limit ?? 100 },
      }),
    );
    return { cursor: data.cursor, spaces: data.spaces.map((entry) => ({ uri: entry.space })) };
  });

// Reading a space, from its authority and its writers' hosts, with a space credential.

export const listSpaceRepos = (
  auth: OAuthUserAgent,
  space: string,
  options: { cursor?: string; limit?: number } = {},
): Promise<ListSpaceReposResult> =>
  call(async () => {
    const limit = options.limit ?? 1000;
    const data = await readerFor(auth, space).listWriters({ cursor: options.cursor, limit });
    return {
      // Unlike the other list endpoints, the space host always returns the last
      // writer's spaceRev as the cursor, so a short page is what signals the end.
      cursor: data.repos.length >= limit ? data.cursor : undefined,
      // Repos removed from the writer set are left out.
      repos: data.repos.flatMap((entry): SpaceRepo[] =>
        entry.type === "repo_write" ? [{ did: entry.repo, rev: entry.repoRev }] : [],
      ),
    };
  });

export const listSpaceRecords = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
  options: {
    collection?: string;
    cursor?: string;
    excludeValues?: boolean;
    limit?: number;
  } = {},
): Promise<ListSpaceRecordsResult> =>
  call(async () => {
    const data = await readerFor(auth, space).listRecords<JSONType>(repo as Did, {
      collection: options.collection as Nsid | undefined,
      cursor: options.cursor,
      excludeValues: options.excludeValues,
      limit: options.limit ?? 1000,
    });
    return { cursor: data.cursor, records: data.records };
  });

export const listSpaceBlobs = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
  options: { cursor?: string; limit?: number } = {},
): Promise<ListSpaceBlobsResult> =>
  call(() =>
    readerFor(auth, space).listBlobs(repo as Did, {
      cursor: options.cursor,
      limit: options.limit ?? 1000,
    }),
  );

/** The record as its host sent it, for one whose MAC or CID didn't check out. */
const fetchUnverifiedRecord = async (
  auth: OAuthUserAgent,
  space: SpaceRef,
  repo: Did,
  collection: Nsid,
  rkey: RecordKey,
) => {
  // Hosts only send a record with a MAC. This one won't be checked, so a throwaway key asks for it.
  const [credential, pds, keyShare] = await Promise.all([
    credentialsFor(auth).resolve(space),
    getPDS(repo),
    P256PrivateKeyExportable.createKeypair().then((key) => key.exportPublicKey("did")),
  ]);
  const data = await ok(
    new Client({ handler: simpleFetchHandler({ service: pds }) }).get(
      "com.atproto.space.getRecord",
      {
        params: { space, repo, collection, rkey },
        headers: {
          ...(await credentialHeaders(credential, repo)),
          [MAC_REQUEST_HEADER]: formatMacRequest(RECORD_MAC_PROFILE, keyShare),
        },
      },
    ),
  );
  return { uri: data.uri, cid: data.cid, value: data.value as JSONType };
};

/** A record, or null when there's none; one that fails verification comes back marked so. */
const readSpaceRecord = async (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
  collection: string,
  rkey: string,
): Promise<GetSpaceRecordResult | null> => {
  const args = [repo as Did, collection as Nsid, rkey as RecordKey] as const;
  try {
    const record = await readerFor(auth, space).getRecord<JSONType>(...args);
    return record && { uri: record.uri, cid: record.cid, value: record.value, verified: true };
  } catch (err) {
    if (!isVerificationError(err)) throw err;
    console.error("Record verification error:", err);
    const record = await fetchUnverifiedRecord(auth, toSpaceRef(space), ...args);
    return { ...record, verified: false, verifyError: describeVerificationError(err) };
  }
};

export const getSpaceRecord = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
  collection: string,
  rkey: string,
): Promise<GetSpaceRecordResult> =>
  call(async () => {
    const record = await readSpaceRecord(auth, space, repo, collection, rkey);
    if (!record) throw new Error("Record not found");
    return record;
  });

/** A blob in the space, checked against its CID. */
export const getSpaceBlob = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
  cid: string,
): Promise<Blob> =>
  call(async () => {
    const blob = await readerFor(auth, space).getBlob(repo as Did, cid);
    if (!blob) throw new Error("Blob not found");
    return new Blob([blob.bytes], { type: blob.contentType ?? "" });
  });

/**
 * Downloads a repo in the Space as a STAR archive, as its host sent it. It's checked first: the
 * commit's MAC shows it came from the author's repo host, and every record has to match it.
 */
export const downloadSpaceRepo = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
): Promise<Blob> =>
  call(async () => {
    // The reader checks the archive as it streams in; a copy of the response keeps its bytes.
    let archive: Promise<Blob> | undefined;
    const reader = readerFor(auth, space, async (input, init) => {
      const response = await fetch(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (response.ok && url.pathname === "/xrpc/com.atproto.space.getRepo") {
        archive = response.clone().blob();
        archive.catch(() => {});
      }
      return response;
    });

    const contents = await reader.streamRepo(repo as Did);
    try {
      // The records are checked against the commit once the last one is in.
      for await (const _ of contents.records);
    } finally {
      await contents.dispose();
    }
    if (!archive) throw new Error("The repo host didn't send the repo");
    return new Blob([await archive], { type: STAR_TYPE });
  });

// Writing, on the account's own PDS.

export const deleteSpaceRecord = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
  collection: string,
  rkey: string,
): Promise<void> =>
  call(async () => {
    if (repo !== auth.sub) throw new Error("You can only delete your own Space records");
    await ok(
      pdsClient(auth).post("com.atproto.space.deleteRecord", {
        input: {
          space: toSpaceRef(space),
          repo: repo as Did,
          collection: collection as Nsid,
          rkey: rkey as RecordKey,
        },
      }),
    );
  });

export const createSpaceRecord = (
  auth: OAuthUserAgent,
  space: string,
  collection: string,
  record: JSONType,
  rkey?: string,
  validate?: boolean,
): Promise<SpaceRecordWriteResult> =>
  call(() =>
    ok(
      pdsClient(auth).post("com.atproto.space.createRecord", {
        input: {
          space: toSpaceRef(space),
          repo: auth.sub,
          collection: collection as Nsid,
          rkey: rkey as RecordKey | undefined,
          validate,
          record: record as Record<string, unknown>,
        },
      }),
    ),
  );

export const putSpaceRecord = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
  collection: string,
  rkey: string,
  record: JSONType,
  validate?: boolean,
): Promise<SpaceRecordWriteResult> =>
  call(async () => {
    if (repo !== auth.sub) throw new Error("You can only edit your own Space records");
    return ok(
      pdsClient(auth).post("com.atproto.space.putRecord", {
        input: {
          space: toSpaceRef(space),
          repo: repo as Did,
          collection: collection as Nsid,
          rkey: rkey as RecordKey,
          validate,
          record: record as Record<string, unknown>,
        },
      }),
    );
  });

const MAX_SPACE_WRITES = 200;

export const deleteSpaceRecords = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
  records: { collection: string; rkey: string }[],
): Promise<void> =>
  call(async () => {
    if (repo !== auth.sub) throw new Error("You can only delete your own Space records");
    const ref = toSpaceRef(space);

    for (let index = 0; index < records.length; index += MAX_SPACE_WRITES) {
      const writes = records.slice(index, index + MAX_SPACE_WRITES).map((record) => ({
        $type: "com.atproto.space.applyWrites#delete" as const,
        collection: record.collection as Nsid,
        rkey: record.rkey as RecordKey,
      }));
      await ok(
        pdsClient(auth).post("com.atproto.space.applyWrites", {
          input: { space: ref, repo: repo as Did, writes },
        }),
      );
    }
  });

/** Deletes every record of yours in the Space. The owner's published policy and members stay. */
export const clearSpaceRecords = (auth: OAuthUserAgent, space: string): Promise<void> =>
  call(async () => {
    await ok(
      pdsClient(auth).post("com.atproto.space.clearRecords", {
        input: { space: toSpaceRef(space), repo: auth.sub },
      }),
    );
  });

/**
 * Takes an account off the Space's writer list. It's added back if it writes here again, so
 * this tidies the list rather than banning anyone.
 */
export const removeSpaceWriter = (
  auth: OAuthUserAgent,
  space: string,
  repo: string,
): Promise<void> =>
  call(async () => {
    assertSpaceAuthority(auth, space, "remove writers from");
    await ok(
      pdsClient(auth).post("com.atproto.space.removeWriter", {
        input: { space: toSpaceRef(space), repo: repo as Did },
        as: null,
      }),
    );
  });

/** The Space's policy and member list as a STAR archive, for moving it to another PDS. */
export const exportSpaceMeta = (auth: OAuthUserAgent, space: string): Promise<Blob> =>
  call(async () => {
    assertSpaceAuthority(auth, space, "export");
    return ok(
      pdsClient(auth).get("com.atproto.space.exportSpaceMeta", {
        params: { space: toSpaceRef(space) },
        headers: { accept: STAR_TYPE },
        as: "blob",
      }),
    );
  });
