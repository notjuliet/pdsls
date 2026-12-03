import type { Nsid } from "@atcute/lexicons";
import { A, useLocation, useNavigate, useParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, type JSX, Show } from "solid-js";

import { SPACE_MANAGE_SPACES_SCOPE_ID } from "../../auth/scope-utils.js";
import DidHoverCard from "../../components/hover-card/did.jsx";
import { timestampFromRkey } from "../../components/repo/record-row.jsx";
import { Button } from "../../components/ui/button.jsx";
import { IconButton } from "../../components/ui/icon-button.jsx";
import { NestedLayout } from "../../components/ui/nested-layout.jsx";
import { addNotification } from "../../components/ui/notification.jsx";
import { Spinner, EmptyState, ErrorNotice, LoadingState } from "../../components/ui/states.jsx";
import { Tabs } from "../../components/ui/tabs.jsx";
import { localDateFromTimestamp, relativeTimeFromTimestamp } from "../../lib/format.js";
import { LoadMoreSentinel } from "../../lib/infinite-scroll.jsx";
import { resolveRawLexicon } from "../../lib/lexicon.js";
import {
  getSpaceInfo,
  listSpaceRepos,
  removeSpaceWriter,
  type SpaceInfo,
  type SpaceRepo,
} from "../../lib/spaces.js";
import {
  makeSpacePath,
  makeSpaceRef,
  makeSpaceRepoPath,
  useSpaceRecords,
  useSpacesAuth,
} from "./context.jsx";
import { SpaceRecordEditor } from "./create-record.jsx";
import { ManageSpaceDialog } from "./manage-space.jsx";
import { SpaceAccessDetails } from "./space-access.jsx";
import { parseSpaceTypeInfo, SpaceTypeDetails, type SpaceTypeInfo } from "./space-type-details.jsx";

const SpaceView = () => {
  const auth = useSpacesAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams();
  const spaceRecords = useSpaceRecords();
  const hidden = () => !!params.spaceRepo;
  const [repos, setRepos] = createSignal<SpaceRepo[]>([]);
  const [cursor, setCursor] = createSignal<string>();
  const [loaded, setLoaded] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [spaceInfo, setSpaceInfo] = createSignal<SpaceInfo>();
  const [spaceInfoResolved, setSpaceInfoResolved] = createSignal(false);
  const [spaceTypeInfo, setSpaceTypeInfo] = createSignal<SpaceTypeInfo>();
  const [spaceTypeLoading, setSpaceTypeLoading] = createSignal(false);
  const [spaceTypeError, setSpaceTypeError] = createSignal<string>();
  let activeKey = "";
  let requestVersion = 0;
  let spaceInfoKey = "";
  let spaceInfoVersion = 0;
  let spaceTypeKey = "";
  let spaceTypeVersion = 0;

  const space = () => makeSpaceRef(params.spaceAuthority!, params.spaceType!, params.skey!);
  const spacePath = () => makeSpacePath(params.spaceAuthority!, params.spaceType!, params.skey!);
  const showingDetails = () => location.hash === "#details";
  const isAuthority = () => params.spaceAuthority === auth().sub;
  const [removing, setRemoving] = createSignal<string>();

  const removeWriter = async (did: string) => {
    if (removing()) return;
    setRemoving(did);
    try {
      await removeSpaceWriter(auth(), space(), did);
      setRepos((current) => current.filter((repo) => repo.did !== did));
      addNotification({
        message: "Removed from the writers. They’re added back if they write here again.",
        type: "success",
        duration: 4000,
      });
    } catch (err) {
      addNotification({
        message: err instanceof Error ? err.message : "Could not remove the writer",
        type: "error",
        duration: 5000,
      });
    } finally {
      setRemoving(undefined);
    }
  };

  const orderedRepos = createMemo(() =>
    [...repos()].sort((a, b) => {
      if (a.did === auth().sub) return -1;
      if (b.did === auth().sub) return 1;
      return a.did.localeCompare(b.did);
    }),
  );
  const hasOwnRepo = createMemo(() => repos().some((repo) => repo.did === auth().sub));
  /**
   * Whether the writer list failed outright, e.g. for someone who left the Space. Their own
   * records are still on their PDS, so their row is shown on its own.
   */
  const writersDenied = () => !!error() && repos().length === 0;
  const shownRepos = () =>
    writersDenied() ? [{ did: auth().sub, rev: "" } satisfies SpaceRepo] : orderedRepos();

  const loadRepos = async (reset = false, version = requestVersion) => {
    if (loading() && !reset) return;

    setLoading(true);
    setError(undefined);
    try {
      const result = await listSpaceRepos(auth(), space(), {
        cursor: reset ? undefined : cursor(),
        limit: 1000,
      });
      if (version !== requestVersion) return;
      setRepos((current) => (reset ? result.repos : [...current, ...result.repos]));
      setCursor(result.cursor);
      setLoaded(true);
    } catch (err) {
      if (version !== requestVersion) return;
      setError(err instanceof Error ? err.message : "Could not load Space writers");
      setLoaded(true);
    } finally {
      if (version === requestVersion) setLoading(false);
    }
  };

  createEffect(() => {
    const key = `${auth().sub}\n${space()}`;
    if (key !== activeKey) {
      activeKey = key;
      requestVersion += 1;
      setRepos([]);
      setCursor(undefined);
      setLoaded(false);
      setLoading(false);
      setError(undefined);
    }
    if (!hidden() && !loaded() && !loading()) void loadRepos(true, requestVersion);
  });

  createEffect(() => {
    if (hidden()) return;

    const agent = auth();
    const spaceRef = space();
    const key = `${agent.sub}\n${spaceRef}`;
    if (key === spaceInfoKey) return;

    spaceInfoKey = key;
    spaceInfoVersion += 1;
    setSpaceInfo(undefined);
    setSpaceInfoResolved(false);

    const version = spaceInfoVersion;
    void getSpaceInfo(agent, spaceRef)
      .then((info) => {
        if (version === spaceInfoVersion) {
          setSpaceInfo(info);
          setSpaceInfoResolved(true);
        }
      })
      .catch(() => {
        if (version === spaceInfoVersion) {
          setSpaceInfo(undefined);
          setSpaceInfoResolved(true);
        }
      });
  });

  createEffect(() => {
    if (hidden()) return;

    const nsid = params.spaceType;
    if (!nsid || nsid === spaceTypeKey) return;

    spaceTypeKey = nsid;
    spaceTypeVersion += 1;
    setSpaceTypeInfo(undefined);
    setSpaceTypeError(undefined);
    setSpaceTypeLoading(true);

    const version = spaceTypeVersion;
    void resolveRawLexicon(nsid as Nsid).then(
      ({ rawSchema }) => {
        if (version !== spaceTypeVersion) return;

        try {
          setSpaceTypeInfo(parseSpaceTypeInfo(rawSchema));
        } catch (err) {
          setSpaceTypeError(
            err instanceof Error ? err.message : "Could not read the Space type declaration",
          );
        } finally {
          setSpaceTypeLoading(false);
        }
      },
      (err) => {
        if (version === spaceTypeVersion) {
          setSpaceTypeError(
            err instanceof Error ? err.message : "Could not resolve the Space type declaration",
          );
          setSpaceTypeLoading(false);
        }
      },
    );
  });

  return (
    <Show when={!hidden()}>
      <div class="flex w-full flex-col gap-3 py-2 pb-10">
        <div class="mb-2 flex min-h-7 items-center justify-between pl-2 text-sm sm:text-base">
          <Tabs
            items={[
              { id: "writers", label: "Writers", href: spacePath() },
              { id: "details", label: "Details", href: `${spacePath()}#details` },
            ]}
            active={showingDetails() ? "details" : "writers"}
          />
          <div class="flex items-center gap-1">
            <Show when={loaded() && !hasOwnRepo()}>
              <SpaceRecordEditor
                authority={params.spaceAuthority!}
                type={params.spaceType!}
                skey={params.skey!}
                space={space()}
                label="Create"
                onSaved={() => void loadRepos(true)}
              />
            </Show>
            <Show when={params.spaceAuthority === auth().sub && spaceInfo()}>
              {(info) => (
                <ManageSpaceDialog
                  info={info()}
                  space={space()}
                  onUpdated={(updated) => {
                    setSpaceInfo(updated);
                    void loadRepos(true);
                  }}
                  onDeleted={() => {
                    spaceRecords.invalidateRecords();
                    navigate("/spaces", { replace: true });
                  }}
                />
              )}
            </Show>
          </div>
        </div>

        <Show when={!showingDetails()}>
          <Show when={loading() && !loaded()}>
            <LoadingState label="Loading writers…" />
          </Show>

          <Show when={!writersDenied() && error()}>
            {(message) => <ErrorNotice message={message()} />}
          </Show>

          <Show when={loaded()}>
            <ul class="flex flex-col">
              <For each={shownRepos()}>
                {(repo) => {
                  // The repo's revision is a TID, so it says when they last wrote here.
                  const lastChange = timestampFromRkey(repo.rev);
                  return (
                    <li class="flex items-center gap-1">
                      <DidHoverCard
                        did={repo.did}
                        class="flex w-full min-w-0 items-center rounded hover:bg-neutral-200 active:bg-neutral-300 dark:hover:bg-neutral-800 dark:active:bg-neutral-700"
                        extra={
                          <Show when={lastChange}>
                            {(timestamp) => (
                              <div class="flex items-center gap-2">
                                <span class="iconify lucide--clock text-neutral-500 dark:text-neutral-400" />
                                <span>
                                  {localDateFromTimestamp(timestamp())}{" "}
                                  {/* The revision is the same TID, as the PDS stores it. */}
                                  <span class="text-neutral-500 dark:text-neutral-400">
                                    ({repo.rev})
                                  </span>
                                </span>
                              </div>
                            )}
                          </Show>
                        }
                        renderTrigger={({ loading: hoverLoading }) => (
                          <A
                            href={makeSpaceRepoPath(
                              params.spaceAuthority!,
                              params.spaceType!,
                              params.skey!,
                              repo.did,
                            )}
                            class="flex w-full min-w-0 items-baseline gap-2 p-2 text-left text-sm"
                            classList={{ "hover-card-trigger-loading": hoverLoading() }}
                          >
                            <span class="min-w-0 truncate font-medium text-blue-500 dark:text-blue-400">
                              {repo.did}
                            </span>
                            <Show when={repo.did === auth().sub}>
                              <span class="shrink-0 self-center rounded border border-neutral-300 px-1 py-px text-[9px] leading-none text-neutral-500 uppercase dark:border-neutral-600 dark:text-neutral-400">
                                You
                              </span>
                            </Show>
                            <Show when={lastChange}>
                              {(timestamp) => (
                                <span class="ml-auto shrink-0 text-xs text-neutral-500 dark:text-neutral-400">
                                  {relativeTimeFromTimestamp(timestamp())}
                                </span>
                              )}
                            </Show>
                          </A>
                        )}
                      />
                      <Show when={isAuthority() && repo.did !== auth().sub && !writersDenied()}>
                        <div class="shrink-0">
                          <IconButton
                            icon={
                              removing() === repo.did
                                ? "lucide--loader-circle animate-spin"
                                : "lucide--user-minus"
                            }
                            label="Remove from writers"
                            scope={SPACE_MANAGE_SPACES_SCOPE_ID}
                            disabled={!!removing()}
                            onClick={() => void removeWriter(repo.did)}
                          />
                        </div>
                      </Show>
                    </li>
                  );
                }}
              </For>
            </ul>

            <Show when={writersDenied() && error()}>
              {(message) => (
                <p class="px-2 text-sm text-neutral-500 dark:text-neutral-400">
                  The other writers couldn’t be loaded: {message().replace(/\.$/, "")}.
                </p>
              )}
            </Show>

            <Show when={repos().length === 0 && !error()}>
              <EmptyState icon="lucide--book-user" message="No writers found" />
            </Show>

            <Show when={cursor()}>
              <Button
                onClick={() => void loadRepos()}
                disabled={loading()}
                classList={{ "w-fit self-center": true }}
              >
                <Show when={loading()} fallback={<span class="iconify lucide--chevrons-down" />}>
                  <Spinner />
                </Show>
                Load more writers
              </Button>
              <LoadMoreSentinel
                hasMore={() => !!cursor() && !error()}
                loading={() => loading()}
                onLoadMore={() => void loadRepos()}
              />
            </Show>
          </Show>
        </Show>

        <Show when={showingDetails()}>
          <div class="flex w-full flex-col gap-4 px-2 pb-10 wrap-anywhere">
            <SpaceTypeDetails
              info={spaceTypeInfo()}
              loading={spaceTypeLoading()}
              error={spaceTypeError()}
            />

            <Show when={!spaceInfoResolved()}>
              <LoadingState label="Loading access details…" />
            </Show>
            <Show when={spaceInfo()}>
              {(info) => (
                <SpaceAccessDetails
                  info={info()}
                  space={space()}
                  authority={params.spaceAuthority!}
                />
              )}
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
};

export const SpaceLayout = (props: { children?: JSX.Element }) => {
  const params = useParams();
  const hasChild = () => !!params.spaceRepo;
  const key = () => `${params.spaceAuthority}/${params.spaceType}/${params.skey}`;

  return (
    <NestedLayout key={key()} hasChild={hasChild()} view={() => <SpaceView />}>
      {props.children}
    </NestedLayout>
  );
};
