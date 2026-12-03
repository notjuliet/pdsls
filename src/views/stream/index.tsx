import { A, useLocation, useNavigate, useSearchParams } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";

import DidHoverCard from "../../components/hover-card/did";
import { JSONValue } from "../../components/json";
import { Button } from "../../components/ui/button";
import { FilterInput } from "../../components/ui/filter-input";
import { HEADING_TEXT_CLASS, InfoRow, MUTED_CLASS } from "../../components/ui/info";
import { TagInput } from "../../components/ui/tag-input";
import { TextInput } from "../../components/ui/text-input";
import { addToClipboard } from "../../lib/copy";
import { localDateFromTimestamp, sortKeys } from "../../lib/format";
import { useFilterShortcut } from "../../lib/keyboard";
import { websocketCloseReasons } from "../../lib/websocket";
import { getStreamType, isChecked, STREAM_CONFIGS, STREAM_TYPES, StreamType } from "./config";
import { compileStreamFilter } from "./filter";
import { decodeFirehoseFrame } from "./firehose";
import { StreamCounts, StreamStats, TOP_COLLECTION_LIMIT, TopCollections } from "./stats";

/** How many events the list shows, and how many of each type are kept to fill it. */
const LIMIT = 20;

const microsToDatetimeLocal = (micros: string): string => {
  const ms = Math.floor(Number(micros) / 1000);
  if (isNaN(ms)) return "";
  const d = new Date(ms);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const datetimeLocalToMicros = (dt: string): string => {
  if (!dt) return "";
  return (new Date(dt).getTime() * 1000).toString();
};

/** The order types are listed in, wherever they come in; types not listed follow in arrival order. */
const TYPE_ORDER = ["create", "update", "delete", "tombstone", "identity", "account", "sync"];

const typeRank = (type: string) => {
  const index = TYPE_ORDER.indexOf(type);
  return index === -1 ? TYPE_ORDER.length : index;
};

const CONNECTED_LABEL_CLASS = "min-w-24 shrink-0 font-sans";
/** The form's labels sit in the same column as the settings shown once connected. */
const FORM_ROW_CLASS = "flex flex-col gap-1 sm:flex-row sm:items-start";
const FORM_LABEL_CLASS = `${CONNECTED_LABEL_CLASS} text-neutral-700 sm:pt-1.5 dark:text-neutral-300`;

const TYPE_COLORS: Record<string, string> = {
  create: "text-green-600 dark:text-green-400",
  update: "text-orange-600 dark:text-orange-400",
  delete: "text-red-500 dark:text-red-400",
  tombstone: "text-red-500 dark:text-red-400",
  identity: "text-purple-600 dark:text-purple-400",
  account: "text-blue-500 dark:text-blue-400",
  sync: "text-pink-600 dark:text-pink-400",
};

/**
 * An event's time without the date when it's from today, which in a live stream is nearly every
 * event. A cursor can replay older ones, which keep their date.
 */
const shortTime = (time: string) => {
  const [date, clock] = time.split(" ");
  return date === localDateFromTimestamp(Date.now()).split(" ")[0] ? clock : time;
};

/** An event's type as its row shows it: commits and links by their action, e.g. "create". */
const displayTypeOf = (streamType: StreamType, record: any) => {
  const info = STREAM_CONFIGS[streamType].parseRecord(record);
  return (info.type === "commit" || info.type === "link" ? info.action : info.type) ?? "unknown";
};

type TypeBuffers = Record<string, { record: any; seq: number }[]>;

/** Keeps the latest events of a type, dropping the oldest past the list's length. */
const pushToBuffer = (buffers: TypeBuffers, type: string, entry: { record: any; seq: number }) => {
  const buffer = (buffers[type] ??= []);
  buffer.push(entry);
  if (buffer.length > LIMIT) buffer.shift();
};

const StreamRecordItem = (props: { record: any; streamType: StreamType }) => {
  const [expanded, setExpanded] = createSignal(false);
  const config = () => STREAM_CONFIGS[props.streamType];
  const info = () => config().parseRecord(props.record);
  const displayType = () => displayTypeOf(props.streamType, props.record);

  const copyRecord = (e: MouseEvent) => {
    e.stopPropagation();
    addToClipboard(JSON.stringify(sortKeys(props.record), null, 2));
  };

  return (
    <div class="flex flex-col gap-2">
      <button
        type="button"
        onclick={() => setExpanded(!expanded())}
        class="flex min-w-0 flex-1 items-start gap-2 px-2 py-2 text-left transition-colors hover:bg-neutral-200/50 active:bg-neutral-200 dark:hover:bg-neutral-800 dark:active:bg-neutral-700"
      >
        <span class="mt-0.5 shrink-0 text-neutral-400 dark:text-neutral-500">
          {expanded() ? (
            <span class="iconify lucide--chevron-down"></span>
          ) : (
            <span class="iconify lucide--chevron-right"></span>
          )}
        </span>
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <div class="flex items-baseline gap-x-1.5 sm:gap-x-2">
            <span
              class={`shrink-0 font-medium ${TYPE_COLORS[displayType()] || "text-neutral-500 dark:text-neutral-400"}`}
            >
              {displayType()}
            </span>
            <Show when={info().collection && info().collection !== info().type}>
              <span class="min-w-0 truncate text-neutral-600 dark:text-neutral-300">
                {info().collection}
              </span>
            </Show>
            <Show when={info().rkey}>
              <span class="truncate text-neutral-400 dark:text-neutral-500">{info().rkey}</span>
            </Show>
          </div>
          {/* The time shares the DID's line, leaving the first line's width to the collection. */}
          <div class="flex items-baseline gap-2 text-xs">
            <Show when={info().did}>
              <span class="min-w-0 truncate" onclick={(e) => e.stopPropagation()}>
                <DidHoverCard newTab did={info().did!} />
              </span>
            </Show>
            <Show when={info().time}>
              {(time) => (
                <span
                  class="ml-auto shrink-0 text-neutral-500 tabular-nums dark:text-neutral-400"
                  title={time()}
                >
                  {shortTime(time())}
                </span>
              )}
            </Show>
          </div>
        </div>
      </button>
      <Show when={expanded()}>
        <div class="mr-2 mb-2 ml-8 flex flex-col items-start gap-1.5">
          <div class="w-full text-xs wrap-anywhere whitespace-pre-wrap md:w-2xl">
            <JSONValue newTab data={props.record} repo={info().did ?? ""} hideBlobs />
          </div>
          {/* Under the JSON it copies, so expanding a row doesn't narrow it. */}
          <button
            type="button"
            onClick={copyRecord}
            class="flex items-center gap-1 font-sans text-xs text-neutral-500 transition-colors hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
          >
            <span class="iconify lucide--copy" />
            Copy JSON
          </button>
        </div>
      </Show>
    </div>
  );
};

export const StreamView = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const streamType = createMemo(() => getStreamType(searchParams.type));
  const config = () => STREAM_CONFIGS[streamType()];

  const [records, setRecords] = createSignal<any[]>([]);
  const [connected, setConnected] = createSignal(false);
  const [paused, setPaused] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  const [connectedInstance, setConnectedInstance] = createSignal("");
  const [parameters, setParameters] = createSignal<{ name: string; value?: string }[]>([]);
  const [stats, setStats] = createSignal<StreamStats>({
    totalEvents: 0,
    eventsPerSecond: 0,
    collections: {},
    types: {},
  });
  // Types left out of the list while the stream runs. They still count.
  const [hiddenTypes, setHiddenTypes] = createSignal<string[]>([]);
  const [currentTime, setCurrentTime] = createSignal(Date.now());
  // What an event has to match to be listed: text, or `field:value` (see ./filter). Like hidden
  // types, it only narrows the list: the counts are the whole stream's.
  const [filter, setFilter] = createSignal(searchParams.filter?.toString() ?? "");
  const [matchCount, setMatchCount] = createSignal(0);
  const matcher = createMemo(() => compileStreamFilter(filter()));

  let socket: WebSocket;
  let formRef!: HTMLFormElement;
  // The latest events of each type, so hiding a busy type fills the list with the others at once,
  // and showing it again brings it straight back. `seq` keeps the arrival order across types.
  let typeBuffers: TypeBuffers = {};
  // The latest events that match the filter, kept apart so a rare match stays listed while
  // busier events pass, and clearing the filter brings the whole list straight back.
  let matchBuffers: TypeBuffers = {};
  let matchedEventsCount = 0;
  let filterInputRef: HTMLInputElement | undefined;
  let seq = 0;
  let rafId: number | null = null;
  let statsIntervalId: number | null = null;
  let statsUpdateIntervalId: number | null = null;
  let currentSecondEventCount = 0;
  let totalEventsCount = 0;
  let collectionsMap: Record<string, number> = {};
  let typesMap: Record<string, number> = {};

  const shownParameters = () => parameters().filter((param) => param.value);

  const filteredCollections = () =>
    searchParams.collections
      ?.toString()
      .split(",")
      .filter((collection) => collection.trim()) ?? [];

  const shouldShowTopCollections = () =>
    streamType() !== "jetstream" || filteredCollections().length !== 1;

  /**
   * How many top collections can appear: a Jetstream filtered to a few exact collections can't
   * show more than those. Wildcards and other streams can fill every row.
   */
  const topCollectionRows = () => {
    const collections = filteredCollections();
    const exact = streamType() === "jetstream" && collections.length > 0;
    return exact && !collections.some((collection) => collection.includes("*"))
      ? Math.min(collections.length, TOP_COLLECTION_LIMIT)
      : TOP_COLLECTION_LIMIT;
  };

  const addRecord = (record: any) => {
    currentSecondEventCount++;
    totalEventsCount++;

    const rawEventType = record.kind || record.$type || "unknown";
    const eventType = rawEventType.includes("#") ? rawEventType.split("#").pop() : rawEventType;

    if (config().topKey) {
      const key = config().topKey!(record);
      if (key) collectionsMap[key] = (collectionsMap[key] || 0) + 1;
    } else if (eventType !== "account" && eventType !== "identity" && eventType !== "sync") {
      const collection =
        record.commit?.collection ||
        record.op?.path?.split("/")[0] ||
        record.link?.source ||
        "unknown";
      collectionsMap[collection] = (collectionsMap[collection] || 0) + 1;
    }

    const type = displayTypeOf(streamType(), record);
    typesMap[type] = (typesMap[type] || 0) + 1;

    const matches = matcher();
    const matched = !matches || matches(record);
    if (matched) matchedEventsCount++;

    // Paused, the buffers hold still too, so filtering works on what was showing.
    if (!paused()) {
      const entry = { record, seq: seq++ };
      pushToBuffer(typeBuffers, type, entry);
      if (matches && matched) pushToBuffer(matchBuffers, type, entry);
      if (rafId === null && matched && !hiddenTypes().includes(type)) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          showLatest();
        });
      }
    }
  };

  /** Shows the latest events of the types that aren't hidden. */
  const showLatest = () => {
    const visible = Object.entries(matcher() ? matchBuffers : typeBuffers)
      .filter(([type]) => !hiddenTypes().includes(type))
      .flatMap(([, buffer]) => buffer)
      .sort((a, b) => a.seq - b.seq)
      .slice(-LIMIT);
    setRecords(visible.map((entry) => entry.record));
  };

  const showCounts = () => {
    setStats((prev) => ({
      ...prev,
      totalEvents: totalEventsCount,
      collections: { ...collectionsMap },
      types: { ...typesMap },
    }));
    setMatchCount(matchedEventsCount);
  };

  /** Lists what's kept that matches the new filter, and counts matches from here on. */
  const changeFilter = (value: string) => {
    setFilter(value);
    setSearchParams({ filter: value.trim() ? value : undefined }, { replace: true });
    // The old filter's matches are checked too, so narrowing it, say from `via:*` to
    // `via:parfait*`, keeps rare matches that the latest events no longer hold.
    const previous = matchBuffers;
    matchBuffers = {};
    matchedEventsCount = 0;
    const matches = matcher();
    if (matches) {
      for (const type of new Set([...Object.keys(typeBuffers), ...Object.keys(previous)])) {
        const bySeq = new Map(
          [...(previous[type] ?? []), ...(typeBuffers[type] ?? [])].map((entry) => [
            entry.seq,
            entry,
          ]),
        );
        const kept = [...bySeq.values()]
          .filter((entry) => matches(entry.record))
          .sort((a, b) => a.seq - b.seq)
          .slice(-LIMIT);
        if (kept.length > 0) matchBuffers[type] = kept;
        matchedEventsCount += kept.length;
      }
    }
    setMatchCount(matchedEventsCount);
    showLatest();
  };

  onMount(() => useFilterShortcut(() => filterInputRef));

  /** Freezes the whole section, or catches it up with what came in meanwhile. */
  const togglePause = () => {
    if (paused()) {
      setPaused(false);
      showCounts();
      setCurrentTime(Date.now());
    } else {
      setPaused(true);
      // An update already queued would change the list just after pausing.
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }
  };

  const toggleType = (type: string) => {
    setHiddenTypes(
      hiddenTypes().includes(type)
        ? hiddenTypes().filter((t) => t !== type)
        : [...hiddenTypes(), type],
    );
    showLatest();
  };

  const disconnect = () => {
    socket?.close();

    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (statsIntervalId !== null) {
      clearInterval(statsIntervalId);
      statsIntervalId = null;
    }
    if (statsUpdateIntervalId !== null) {
      clearInterval(statsUpdateIntervalId);
      statsUpdateIntervalId = null;
    }

    totalEventsCount = 0;
    currentSecondEventCount = 0;
    collectionsMap = {};
    typesMap = {};
    setConnected(false);
    setPaused(false);
    setStats((prev) => ({ ...prev, eventsPerSecond: 0 }));
  };

  const onWebsocketClose = (event: CloseEvent) => {
    const code = event.code.toString();
    if (code === "1000" || code === "1005") return;

    setNotice(`Connection closed: ${websocketCloseReasons[code] ?? "Unknown reason"}`);
    disconnect();
  };

  const connectStream = async (formData: FormData) => {
    setNotice("");
    if (connected()) {
      disconnect();
      return;
    }
    setRecords([]);

    const instance = formData.get("instance")?.toString() ?? config().defaultInstance;
    const url = config().buildUrl(instance, formData);

    // Save all form fields to URL params
    const params: Record<string, string | undefined> = { type: streamType(), instance };
    config().fields.forEach((field) => {
      params[field.searchParam] = formData.get(field.name)?.toString();
      // An unchecked box sends nothing, so one that's on by default has to say it's off.
      if (field.defaultChecked && !params[field.searchParam]) params[field.searchParam] = "off";
    });
    setSearchParams(params);

    // What the stream was connected with, shown while it runs. Checkboxes share one row, since
    // their labels are too long for the label column.
    const checked = config()
      .fields.filter((f) => f.type === "checkbox" && formData.get(f.name) === "on")
      .map((f) => f.label);
    setConnectedInstance(instance.replace(/^wss?:\/\//, "").replace(/\/subscribe$/, ""));
    setParameters([
      ...config()
        .fields.filter((f) => f.type !== "checkbox")
        .map((f) => ({
          name: f.label,
          value: formData.get(f.name)?.toString().split(",").join(", "),
        })),
      { name: "Options", value: checked.join(", ") },
    ]);

    setConnected(true);
    const now = Date.now();
    setCurrentTime(now);

    totalEventsCount = 0;
    collectionsMap = {};
    typesMap = Object.fromEntries(
      config()
        .eventTypes(formData)
        .map((type) => [type, 0]),
    );
    typeBuffers = {};
    matchBuffers = {};
    matchedEventsCount = 0;
    setMatchCount(0);
    setHiddenTypes([]);

    setStats({
      connectedAt: now,
      totalEvents: 0,
      eventsPerSecond: 0,
      collections: {},
      types: { ...typesMap },
    });

    // Paused, the counts and timer hold still with the list, but keep counting underneath.
    statsUpdateIntervalId = window.setInterval(() => {
      if (!paused()) showCounts();
    }, 50);

    statsIntervalId = window.setInterval(() => {
      if (!paused()) {
        setStats((prev) => ({ ...prev, eventsPerSecond: currentSecondEventCount }));
        setCurrentTime(Date.now());
      }
      currentSecondEventCount = 0;
    }, 1000);

    const onConnectionError = (message: string) => {
      socket.removeEventListener("close", onWebsocketClose);
      setNotice(message);
      disconnect();
    };

    if (!config().cborFrames) {
      socket = new WebSocket(url);
      socket.addEventListener("message", (event) => {
        const rec = JSON.parse(event.data);
        if (config().filter && !config().filter!(rec, formData)) return;
        const isFilteredEvent = rec.kind === "account" || rec.kind === "identity";
        if (!isFilteredEvent || streamType() !== "jetstream" || searchParams.allEvents === "on")
          addRecord(rec);
      });
    } else {
      const cursor = formData.get("cursor")?.toString();
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      socket = new WebSocket(`${url}/xrpc/com.atproto.sync.subscribeRepos${query}`);
      socket.binaryType = "arraybuffer";
      socket.addEventListener("message", (event) => {
        try {
          decodeFirehoseFrame(new Uint8Array(event.data)).forEach(addRecord);
        } catch (err) {
          console.error(err);
          onConnectionError(
            `Connection error: ${err instanceof Error ? err.message : "Unknown error"}`,
          );
        }
      });
    }
    socket.addEventListener("close", onWebsocketClose);
    socket.addEventListener("error", () => onConnectionError("Connection error"));
  };

  onMount(() => {
    if (searchParams.instance) {
      const formData = new FormData();
      formData.append("instance", searchParams.instance.toString());
      config().fields.forEach((field) => {
        const value = searchParams[field.searchParam];
        if (field.type === "checkbox") {
          if (isChecked(field, value)) formData.append(field.name, "on");
        } else if (value) formData.append(field.name, value.toString());
      });
      connectStream(formData);
    }
  });

  createEffect(
    on(
      streamType,
      // Deferred, so this only runs on a switch. (A deferred `on` never passes the previous type
      // on its first switch, so don't check for one.)
      () => {
        if (connected()) disconnect();
        setRecords([]);
        typeBuffers = {};
        matchBuffers = {};
        matchedEventsCount = 0;
        setMatchCount(0);
        setHiddenTypes([]);
        setNotice("");
      },
      { defer: true },
    ),
  );

  onCleanup(() => {
    socket?.close();
    if (rafId !== null) cancelAnimationFrame(rafId);
    if (statsIntervalId !== null) clearInterval(statsIntervalId);
    if (statsUpdateIntervalId !== null) clearInterval(statsUpdateIntervalId);
  });

  createEffect(() => {
    document.title = `${config().label} - PDSls`;
  });
  return (
    <div class="flex w-full flex-col gap-3">
      <nav
        aria-label="Stream type"
        class="mx-2 grid grid-cols-4 border-b border-neutral-200 text-sm dark:border-neutral-700"
      >
        <For each={STREAM_TYPES}>
          {(type) => (
            <A
              end
              class="-mb-px flex min-w-0 items-center justify-center border-b-2 px-2 py-2 transition-colors"
              classList={{
                "border-neutral-700 text-neutral-900 dark:border-neutral-200 dark:text-neutral-100":
                  streamType() === type,
                "border-transparent text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200":
                  streamType() !== type,
              }}
              href={`/streams?type=${type}`}
            >
              <span class="truncate">{STREAM_CONFIGS[type].label}</span>
            </A>
          )}
        </For>
      </nav>

      <div class="flex w-full flex-col gap-3">
        {/* Explains the stream while choosing its settings; once connected, the settings say enough. */}
        <Show when={!connected()}>
          <p class="px-2 text-sm text-neutral-500 dark:text-neutral-400">{config().description}</p>
        </Show>

        <section class="w-full">
          <Show when={!connected()}>
            <form
              ref={formRef}
              class="flex w-full flex-col gap-2.5 px-2 text-sm [&_input[type=text]]:py-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                void connectStream(new FormData(formRef));
              }}
            >
              <label class={FORM_ROW_CLASS}>
                <span class={FORM_LABEL_CLASS}>Instance</span>
                <TextInput
                  name="instance"
                  value={searchParams.instance ?? config().defaultInstance}
                  class="min-w-0 grow"
                />
              </label>

              <For each={config().fields.filter((field) => field.type !== "checkbox")}>
                {(field) => {
                  let inputRef!: HTMLInputElement;
                  let pickerRef!: HTMLInputElement;
                  return (
                    <label class={FORM_ROW_CLASS}>
                      <span class={FORM_LABEL_CLASS}>{field.label}</span>
                      <Show when={field.type === "tags"}>
                        <TagInput
                          name={field.name}
                          placeholder={field.placeholder}
                          initialValues={
                            (searchParams[field.searchParam] as string)
                              ?.split(",")
                              .filter((v) => v.trim().length > 0) ?? []
                          }
                        />
                      </Show>

                      <Show when={field.type === "text"}>
                        <div class="relative flex min-w-0 grow">
                          <TextInput
                            ref={inputRef}
                            name={field.name}
                            placeholder={field.placeholder}
                            value={(searchParams[field.searchParam] as string) ?? ""}
                            class={`min-w-0 grow ${field.datetimePicker ? "pr-8 pointer-coarse:pr-10" : ""}`}
                            onInput={() => {
                              if (field.datetimePicker && pickerRef) {
                                pickerRef.value = microsToDatetimeLocal(inputRef.value);
                              }
                            }}
                          />
                          <Show when={field.datetimePicker}>
                            {/* The browser's own picker, invisible over the icon, so it still opens
                                from the keyboard and on phones. */}
                            <span class="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-base text-neutral-700 focus-within:text-neutral-950 hover:text-neutral-950 dark:text-neutral-300 dark:focus-within:text-white dark:hover:text-white pointer-coarse:w-10">
                              <span class="iconify lucide--calendar" />
                              <input
                                ref={pickerRef}
                                type="datetime-local"
                                step="1"
                                aria-label="Pick a time"
                                title="Pick a time"
                                value={microsToDatetimeLocal(
                                  (searchParams[field.searchParam] as string) ??
                                    (Date.now() * 1000).toString(),
                                )}
                                class="absolute inset-0 cursor-pointer opacity-0 dark:scheme-dark pointer-coarse:text-base"
                                onClick={(e) => e.currentTarget.showPicker?.()}
                                onInput={(e) => {
                                  inputRef.value = datetimeLocalToMicros(e.currentTarget.value);
                                }}
                              />
                            </span>
                          </Show>
                        </div>
                      </Show>
                    </label>
                  );
                }}
              </For>

              <div class="flex flex-wrap items-center gap-2 pt-1 sm:pl-25">
                <For each={config().fields.filter((field) => field.type === "checkbox")}>
                  {(field) => (
                    <label class="flex items-center gap-2 pointer-coarse:py-2">
                      <input
                        type="checkbox"
                        name={field.name}
                        id={field.name}
                        checked={isChecked(field, searchParams[field.searchParam])}
                      />
                      <span class="select-none">{field.label}</span>
                    </label>
                  )}
                </For>
                <div class="ml-auto">
                  <Button
                    type="submit"
                    variant="primary"
                    classList={{ "min-h-8 pointer-coarse:min-h-9 pointer-coarse:px-3": true }}
                  >
                    <span class="iconify lucide--play" />
                    Start
                  </Button>
                </div>
              </div>
            </form>
          </Show>

          <Show when={connected()}>
            <div class="flex w-full flex-col gap-4 px-2">
              {/* The instance heads the settings it was connected with. */}
              <div class="flex flex-col gap-0.5">
                {/* With settings below, a label column wide enough for "Connected to" lines the instance up with their values. */}
                <p class={`mb-0.5 flex items-baseline gap-1 ${HEADING_TEXT_CLASS}`}>
                  <span
                    class={`${shownParameters().length > 0 ? CONNECTED_LABEL_CLASS : "shrink-0"} font-normal ${MUTED_CLASS}`}
                  >
                    Connected to
                  </span>
                  <span class="min-w-0 truncate">{connectedInstance()}</span>
                </p>
                <For each={shownParameters()}>
                  {(param) => (
                    <InfoRow label={param.name} labelClass={CONNECTED_LABEL_CLASS}>
                      {param.value}
                    </InfoRow>
                  )}
                </For>
              </div>
              <Show when={shouldShowTopCollections()}>
                <TopCollections
                  stats={stats()}
                  streamType={streamType()}
                  rows={topCollectionRows()}
                />
              </Show>
            </div>
          </Show>
        </section>
      </div>

      <Show when={notice().length}>
        <div class="px-2 text-sm text-red-600 dark:text-red-400">{notice()}</div>
      </Show>

      <Show when={connected() || records().length > 0}>
        {/* Set apart from the settings above: the framed list is the live part of the page. */}
        <section class="mt-3 flex w-full flex-col gap-2 px-2">
          <div class="flex items-center gap-2">
            <h2 class="text-sm text-neutral-500 dark:text-neutral-400">Events</h2>
            <Show when={connected()}>
              <StreamCounts stats={stats()} currentTime={currentTime()} />
            </Show>
            <Show when={connected()}>
              <div class="ml-auto flex shrink-0 gap-2">
                <Button
                  ontouchstart={(e) => {
                    e.preventDefault();
                    requestAnimationFrame(togglePause);
                  }}
                  onClick={togglePause}
                >
                  <span class={`iconify ${paused() ? "lucide--play" : "lucide--pause"}`} />
                  {/* Both buttons are only icons on phones, so the event counts fit beside them. */}
                  <span class="max-sm:sr-only">{paused() ? "Resume" : "Pause"}</span>
                </Button>
                <Button
                  ontouchstart={(e) => {
                    e.preventDefault();
                    requestAnimationFrame(() => disconnect());
                  }}
                  onClick={disconnect}
                >
                  <span class="iconify lucide--square" />
                  <span class="max-sm:sr-only">Stop</span>
                </Button>
              </div>
            </Show>
          </div>
          <div class="flex items-center gap-2">
            {/* Sized like the form's inputs above: the border adds 2px that their outline doesn't. */}
            <FilterInput
              class="grow focus-within:border-neutral-400 dark:focus-within:border-neutral-400"
              inputClass="min-w-0 grow py-1.25 text-sm select-none placeholder:text-sm focus:outline-none pointer-coarse:text-base"
              inputRef={(input) => (filterInputRef = input)}
              placeholder="Filter by text, or a field like via:parfait*"
              value={filter()}
              onInput={changeFilter}
            />
            <Show when={matcher()}>
              <span class="shrink-0 text-xs text-neutral-500 tabular-nums dark:text-neutral-400">
                {matchCount().toLocaleString()} matching
              </span>
            </Show>
          </div>
          {/* Hides or shows a type in the list, always in the same order. Every type the stream can
              send is there from the start, so nothing moves as events come in, and the chips stay
              after disconnecting to filter what's left. One type alone has nothing to filter. */}
          <Show when={Object.keys(stats().types).length > 1}>
            <div class="flex flex-wrap gap-1.5">
              {/* Keyed by type, so a chip stays put as its count updates. */}
              <For each={Object.keys(stats().types).sort((a, b) => typeRank(a) - typeRank(b))}>
                {(type) => {
                  const hidden = () => hiddenTypes().includes(type);
                  return (
                    <button
                      type="button"
                      onClick={() => toggleType(type)}
                      aria-pressed={!hidden()}
                      title={hidden() ? `Show ${type} events` : `Hide ${type} events`}
                      class="flex items-center gap-1.5 rounded-full border border-neutral-200 px-2 py-0.5 text-xs transition-colors hover:bg-neutral-200/50 dark:border-neutral-700/60 dark:hover:bg-neutral-800"
                      classList={{ "opacity-40": hidden() }}
                    >
                      {/* Only the type is struck through: its count still goes up while it's hidden. */}
                      <span
                        class={`font-medium ${TYPE_COLORS[type] || "text-neutral-500 dark:text-neutral-400"}`}
                        classList={{ "line-through": hidden() }}
                      >
                        {type}
                      </span>
                      <span class="text-neutral-500 tabular-nums dark:text-neutral-400">
                        {stats().types[type].toLocaleString()}
                      </span>
                    </button>
                  );
                }}
              </For>
            </div>
          </Show>
          <Show
            when={records().length > 0}
            fallback={
              <div class="rounded-lg border border-neutral-200 px-2 py-4 text-sm text-neutral-500 dark:border-neutral-700/60 dark:text-neutral-400">
                {matcher() ? "No events match your filter" : "Waiting for events…"}
              </div>
            }
          >
            <div class="w-full divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 font-mono text-xs [overflow-anchor:auto] sm:text-sm dark:divide-neutral-700/60 dark:border-neutral-700/60">
              <For each={records().toReversed()}>
                {(rec) => (
                  <div class="[overflow-anchor:none]">
                    <StreamRecordItem record={rec} streamType={streamType()} />
                  </div>
                )}
              </For>
            </div>
            {/* Anchors the scroll position as events come in. Outside the list, so the last event
                doesn't get a divider above the list's own border. */}
            <div class="h-px [overflow-anchor:auto]" />
          </Show>
        </section>
      </Show>
    </div>
  );
};

export const LegacyStreamRedirect = () => {
  const location = useLocation();
  const navigate = useNavigate();

  onMount(() => {
    const params = new URLSearchParams(location.search);
    params.set("type", getStreamType(location.pathname.slice(1)));
    navigate(`/streams?${params.toString()}`, { replace: true });
  });

  return null;
};
