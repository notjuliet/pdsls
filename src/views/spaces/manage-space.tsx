import { createMemo, createSignal, Show } from "solid-js";
import { createStore } from "solid-js/store";

import { SPACE_MANAGE_SPACES_SCOPE_ID } from "../../auth/scope-utils.js";
import { Button } from "../../components/ui/button.jsx";
import { IconButton } from "../../components/ui/icon-button.jsx";
import { Modal } from "../../components/ui/modal.jsx";
import { addNotification } from "../../components/ui/notification.jsx";
import { PermissionButton } from "../../components/ui/permission-button.jsx";
import { Spinner } from "../../components/ui/states.jsx";
import {
  deleteSpace as deleteSpaceRequest,
  exportSpaceMeta,
  parseSpaceUri,
  type SpaceInfo,
  updateSpace,
} from "../../lib/spaces.js";
import { useSpacesAuth } from "./context.jsx";
import { downloadFile, starFileName } from "./download.js";
import {
  defaultSpaceSettings,
  parseSpaceSettings,
  SpaceSettingsFields,
  spaceSettingsFromInfo,
} from "./space-settings.jsx";
import { headerButtonClass, headerButtonDisabledClass } from "./styles.js";

export const ManageSpaceDialog = (props: {
  info: SpaceInfo;
  space: string;
  onUpdated: (info: SpaceInfo) => void;
  onDeleted: () => void;
}) => {
  const auth = useSpacesAuth();
  const [open, setOpen] = createSignal(false);
  const [openDelete, setOpenDelete] = createSignal(false);
  const [submitting, setSubmitting] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const [exporting, setExporting] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  const [settings, setSettings] = createStore(defaultSpaceSettings());
  const editableSettings = createMemo(() => spaceSettingsFromInfo(props.info));
  // A new kind of policy replaces the old one wholesale, member list included.
  const losesMembers = () => props.info.policy.kind === "member" && settings.kind !== "member";

  const openDialog = () => {
    const current = editableSettings();
    if (current) setSettings(current);
    setNotice("");
    setOpenDelete(false);
    setOpen(true);
  };

  const closeDialog = () => {
    if (submitting() || deleting()) return;
    if (openDelete()) {
      setOpenDelete(false);
    } else {
      setOpen(false);
    }
  };

  const save = async () => {
    if (submitting()) return;

    let policy;
    try {
      policy = parseSpaceSettings(settings);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Invalid Space configuration");
      return;
    }

    setSubmitting(true);
    setNotice("");
    try {
      await updateSpace(auth(), props.space, policy);
      props.onUpdated({ uri: props.info.uri, policy });
      setOpen(false);

      addNotification({ message: "Space updated", type: "success", duration: 3000 });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not update the Space");
    } finally {
      setSubmitting(false);
    }
  };

  /** The policy and member list, which a move to another PDS takes along with the records. */
  const exportSpace = async () => {
    if (exporting()) return;
    setExporting(true);
    const parsed = parseSpaceUri(props.space);
    await downloadFile(
      () => exportSpaceMeta(auth(), props.space),
      starFileName("space", parsed?.type ?? "", parsed?.skey ?? ""),
    );
    setExporting(false);
  };

  const deleteSpace = async () => {
    if (deleting()) return;

    setDeleting(true);
    try {
      await deleteSpaceRequest(auth(), props.space);
      // Stays on the delete step while the dialog fades out; opening it again starts over.
      setOpen(false);

      addNotification({ message: "Space deleted", type: "success", duration: 3000 });
      props.onDeleted();
    } catch (err) {
      addNotification({
        message: err instanceof Error ? err.message : "Could not delete the Space",
        type: "error",
        duration: 5000,
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <PermissionButton
        scope={SPACE_MANAGE_SPACES_SCOPE_ID}
        class={headerButtonClass}
        disabledClass={headerButtonDisabledClass}
        onClick={openDialog}
      >
        Manage
      </PermissionButton>

      <Modal
        open={open()}
        onClose={closeDialog}
        closeOnClick={false}
        alignTop
        contentClass="flex max-h-[calc(100vh-5rem)] w-[calc(100%-1rem)] max-w-[30.5rem] flex-col"
      >
        <div class="mb-3 flex items-center justify-between">
          <h2 class="font-semibold">{openDelete() ? "Delete this Space?" : "Manage Space"}</h2>
          <IconButton icon="lucide--x" label="Close" tooltip={false} onClick={closeDialog} />
        </div>

        <Show
          when={!openDelete()}
          fallback={
            <div>
              <p class="text-sm text-neutral-600 dark:text-neutral-400">
                Your records in this Space will be deleted. Other members’ records will become
                inaccessible.
              </p>
              <p class="mt-1 mb-3 text-sm text-neutral-600 dark:text-neutral-400">
                This cannot be undone.
              </p>
              <div class="flex justify-end gap-2">
                <Button disabled={deleting()} onClick={() => setOpenDelete(false)}>
                  Cancel
                </Button>
                <Button disabled={deleting()} onClick={() => void deleteSpace()} variant="danger">
                  <Show when={deleting()}>
                    <Spinner />
                  </Show>
                  {deleting() ? "Deleting…" : "Delete"}
                </Button>
              </div>
            </div>
          }
        >
          <div class="-mx-0.5 min-h-0 overflow-y-auto px-0.5">
            <form
              class="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <Show
                when={editableSettings()}
                fallback={
                  <p class="text-sm text-neutral-600 dark:text-neutral-400">
                    This Space uses configuration that PDSls cannot edit.
                  </p>
                }
              >
                <SpaceSettingsFields settings={settings} setSettings={setSettings} />
                <Show when={losesMembers()}>
                  <p class="text-sm text-amber-600 dark:text-amber-500">
                    Switching away from Members deletes this Space's member list, and switching back
                    won't restore it.
                  </p>
                </Show>
              </Show>

              <Show when={notice()}>
                <div class="text-sm text-red-500 dark:text-red-400">{notice()}</div>
              </Show>

              <div class="flex w-full justify-between gap-2">
                <div class="flex gap-2">
                  <Button
                    disabled={submitting() || deleting()}
                    onClick={() => setOpenDelete(true)}
                    classList={{
                      "border-red-300! text-red-500! hover:bg-red-50! active:bg-red-100! dark:border-red-800! dark:text-red-400! dark:hover:bg-red-950/30! dark:active:bg-red-950/50!": true,
                    }}
                  >
                    Delete
                  </Button>
                  <Button disabled={exporting()} onClick={() => void exportSpace()}>
                    <Show when={exporting()} fallback={<span class="iconify lucide--download" />}>
                      <Spinner />
                    </Show>
                    Export
                  </Button>
                </div>
                <Show when={editableSettings()}>
                  <Button type="submit" disabled={submitting()} variant="primary">
                    <Show when={submitting()}>
                      <Spinner />
                    </Show>
                    {submitting() ? "Saving…" : "Save"}
                  </Button>
                </Show>
              </div>
            </form>
          </div>
        </Show>
      </Modal>
    </>
  );
};
