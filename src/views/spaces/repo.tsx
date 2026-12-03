import { type RouteSectionProps, useLocation, useParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, Show } from "solid-js";

import { SPACE_MANAGE_RECORDS_SCOPE_ID } from "../../auth/scope-utils.js";
import { CollectionList } from "../../components/repo/collection-list.jsx";
import { Button } from "../../components/ui/button.jsx";
import { IconButton } from "../../components/ui/icon-button.jsx";
import { Modal } from "../../components/ui/modal.jsx";
import { NestedLayout } from "../../components/ui/nested-layout.jsx";
import { addNotification } from "../../components/ui/notification.jsx";
import { Spinner, EmptyState, ErrorNotice, LoadingState } from "../../components/ui/states.jsx";
import { Tabs } from "../../components/ui/tabs.jsx";
import { LoadMoreSentinel } from "../../lib/infinite-scroll.jsx";
import {
  clearSpaceRecords,
  downloadSpaceRepo,
  listSpaceRecords,
  type SpaceRecord,
} from "../../lib/spaces.js";
import { SpaceBlobList } from "./blobs.jsx";
import {
  makeSpaceCollectionPath,
  makeSpaceRef,
  makeSpaceRepoPath,
  useSpaceRecords,
  useSpacesAuth,
} from "./context.jsx";
import { SpaceRecordEditor } from "./create-record.jsx";
import { downloadFile, starFileName } from "./download.js";

const SpaceRepoView = () => {
  const auth = useSpacesAuth();
  const spaceRecords = useSpaceRecords();
  const location = useLocation();
  const params = useParams();
  const hidden = () => !!params.collection || !!params.cid;
  const selectedTab = () => (location.hash === "#blobs" ? "blobs" : "collections");
  const repo = () => params.spaceRepo!;
  const [records, setRecords] = createSignal<SpaceRecord[]>([]);
  const [cursor, setCursor] = createSignal<string>();
  const [loaded, setLoaded] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [downloading, setDownloading] = createSignal(false);
  const [confirmClear, setConfirmClear] = createSignal(false);
  const [clearing, setClearing] = createSignal(false);
  let activeKey = "";
  let requestVersion = 0;

  const space = () => makeSpaceRef(params.spaceAuthority!, params.spaceType!, params.skey!);
  const repoPath = () =>
    makeSpaceRepoPath(params.spaceAuthority!, params.spaceType!, params.skey!, repo());

  const collections = createMemo(() => {
    const grouped = new Map<string, number>();
    for (const record of records()) {
      grouped.set(record.collection, (grouped.get(record.collection) ?? 0) + 1);
    }
    return Array.from(grouped.entries()).sort(([a], [b]) => a.localeCompare(b));
  });

  const loadRecords = async (reset = false, version = requestVersion) => {
    if (loading() && !reset) return;

    setLoading(true);
    setError(undefined);
    try {
      const result = await listSpaceRecords(auth(), space(), repo(), {
        cursor: reset ? undefined : cursor(),
        excludeValues: true,
        limit: 1000,
      });
      if (version !== requestVersion) return;
      setRecords((current) => (reset ? result.records : [...current, ...result.records]));
      setCursor(result.cursor);
      setLoaded(true);
    } catch (err) {
      if (version !== requestVersion) return;
      setError(err instanceof Error ? err.message : "Could not load Space collections");
      setLoaded(true);
    } finally {
      if (version === requestVersion) setLoading(false);
    }
  };

  const download = async () => {
    if (downloading()) return;
    setDownloading(true);
    await downloadFile(
      () => downloadSpaceRepo(auth(), space(), repo()),
      starFileName(repo(), params.spaceType!, params.skey!),
    );
    setDownloading(false);
  };

  const clearRecords = async () => {
    if (clearing()) return;
    setClearing(true);
    try {
      await clearSpaceRecords(auth(), space());
      setConfirmClear(false);
      addNotification({ message: "Your records were deleted", type: "success", duration: 3000 });
    } catch (err) {
      addNotification({
        message: err instanceof Error ? err.message : "Could not delete your records",
        type: "error",
        duration: 5000,
      });
    } finally {
      setClearing(false);
      spaceRecords.invalidateRecords();
    }
  };

  createEffect(() => {
    const key = `${auth().sub}\n${space()}\n${repo()}\n${spaceRecords.recordsVersion()}`;
    if (key !== activeKey) {
      activeKey = key;
      requestVersion += 1;
      setRecords([]);
      setCursor(undefined);
      setLoaded(false);
      setLoading(false);
      setError(undefined);
    }
    if (!hidden() && selectedTab() === "collections" && !loaded() && !loading()) {
      void loadRecords(true, requestVersion);
    }
  });

  return (
    <Show when={!hidden()}>
      <div class="flex w-full flex-col gap-3 py-2 pb-10">
        <div class="mb-2 flex min-h-7 items-center justify-between pl-2 text-sm sm:text-base">
          <Tabs
            items={[
              { id: "collections", label: "Collections", href: `${repoPath()}#collections` },
              { id: "blobs", label: "Blobs", href: `${repoPath()}#blobs` },
            ]}
            active={selectedTab()}
          />
          <div class="flex items-center gap-1">
            <IconButton
              icon={downloading() ? "lucide--loader-circle animate-spin" : "lucide--download"}
              label="Download repo"
              disabled={downloading()}
              onClick={() => void download()}
            />
            <Show when={selectedTab() === "collections" && repo() === auth().sub}>
              <Show when={records().length > 0}>
                <IconButton
                  icon="lucide--trash-2"
                  label="Delete all your records"
                  scope={SPACE_MANAGE_RECORDS_SCOPE_ID}
                  onClick={() => setConfirmClear(true)}
                />
              </Show>
              <SpaceRecordEditor
                authority={params.spaceAuthority!}
                type={params.spaceType!}
                skey={params.skey!}
                space={space()}
                label="Create"
              />
            </Show>
          </div>
        </div>

        <Modal
          open={confirmClear()}
          onClose={() => !clearing() && setConfirmClear(false)}
          contentClass="w-[calc(100%-1rem)] max-w-sm"
        >
          <h2 class="mb-2 font-semibold">Delete all your records?</h2>
          <p class="text-sm text-neutral-600 dark:text-neutral-400">
            Every record you’ve written in this Space will be deleted. This cannot be undone.
          </p>
          <div class="mt-3 flex justify-end gap-2">
            <Button disabled={clearing()} onClick={() => setConfirmClear(false)}>
              Cancel
            </Button>
            <Button disabled={clearing()} onClick={() => void clearRecords()} variant="danger">
              <Show when={clearing()}>
                <Spinner />
              </Show>
              {clearing() ? "Deleting…" : "Delete all"}
            </Button>
          </div>
        </Modal>

        <Show when={selectedTab() === "collections"}>
          <Show when={loading() && !loaded()}>
            <LoadingState label="Loading collections…" />
          </Show>

          <Show when={error()}>{(message) => <ErrorNotice message={message()} />}</Show>

          <Show when={loaded() && (!error() || records().length > 0)}>
            <div class="px-2">
              <CollectionList
                collections={collections().map(([collection, count]) => ({
                  nsid: collection,
                  count: `${count.toLocaleString()}${cursor() ? "+" : ""}`,
                  href: makeSpaceCollectionPath(
                    params.spaceAuthority!,
                    params.spaceType!,
                    params.skey!,
                    repo(),
                    collection,
                  ),
                }))}
                fallback={<EmptyState icon="lucide--folder-open" message="No collections found" />}
              />
            </div>

            <Show when={cursor()}>
              <Button
                onClick={() => void loadRecords()}
                disabled={loading()}
                classList={{ "w-fit self-center": true }}
              >
                <Show when={loading()} fallback={<span class="iconify lucide--chevrons-down" />}>
                  <Spinner />
                </Show>
                Load more records
              </Button>
              <LoadMoreSentinel
                hasMore={() => !!cursor() && !error()}
                loading={() => loading()}
                onLoadMore={() => void loadRecords()}
              />
            </Show>
          </Show>
        </Show>

        <Show when={selectedTab() === "blobs"}>
          <SpaceBlobList
            auth={auth}
            space={space()}
            repo={repo()}
            repoPath={makeSpaceRepoPath(
              params.spaceAuthority!,
              params.spaceType!,
              params.skey!,
              repo(),
            )}
          />
        </Show>
      </div>
    </Show>
  );
};

export const SpaceRepoLayout = (props: RouteSectionProps) => {
  const params = useParams();
  const hasChild = () => !!params.collection || !!params.cid;
  const key = () =>
    `${params.spaceAuthority}/${params.spaceType}/${params.skey}/${params.spaceRepo}`;

  return (
    <NestedLayout key={key()} hasChild={hasChild()} view={() => <SpaceRepoView />}>
      {props.children}
    </NestedLayout>
  );
};
