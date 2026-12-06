/* @refresh reload */
import { Route, Router } from "@solidjs/router";
import { lazy } from "solid-js";
import { render } from "solid-js/web";

import { restoreAfterSignIn } from "./auth/return-to.ts";
import { Layout } from "./layout.tsx";
import { restoreAddress } from "./lib/restore-address.ts";

import "./styles/index.css";
import { AccountLoginView, AccountPermissionsView } from "./views/account.tsx";
import { CarView } from "./views/car/explore.tsx";
import { CollectionLayout } from "./views/collection.tsx";
import { Home } from "./views/home.tsx";
import { LegacyLabelsRedirect } from "./views/labels.tsx";
import { LexiconRedirect } from "./views/lexicon-redirect.tsx";
import { PdsLayout } from "./views/pds.tsx";
import { RecordView } from "./views/record.tsx";
import { BlobDebugView } from "./views/repo/blob-debug.tsx";
import { RepoLayout, repoPreload } from "./views/repo/index.tsx";
import { Settings } from "./views/settings.tsx";
import { LegacyStreamRedirect, StreamView } from "./views/stream";

// Space pages, and atcute's Space libraries with them, load when one is opened.
type SpaceViews = typeof import("./views/spaces/index.tsx");
const spaceView = <K extends keyof SpaceViews>(name: K) =>
  lazy(() => import("./views/spaces/index.tsx").then((views) => ({ default: views[name] })));
const SpacesLayout = spaceView("SpacesLayout");
const SpaceRouteLayout = spaceView("SpaceRouteLayout");
const SpaceRepoLayout = spaceView("SpaceRepoLayout");
const SpaceCollectionLayout = spaceView("SpaceCollectionLayout");
const SpaceRecordView = spaceView("SpaceRecordView");
const SpaceBlobView = spaceView("SpaceBlobView");
const LegacySpaceRedirect = spaceView("LegacySpaceRedirect");

// iOS Safari zooms into fields under 16px when they're focused. There, maximum-scale only stops
// that and pinch zoom still works, but other browsers would lose pinch zoom, so it's iOS only.
const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
if (isIOS) {
  const viewport = document.querySelector('meta[name="viewport"]');
  viewport?.setAttribute("content", `${viewport.getAttribute("content")}, maximum-scale=1`);
}

restoreAddress();
restoreAfterSignIn();

render(
  () => (
    <Router root={Layout}>
      <Route path="/" component={Home} />
      <Route path="/streams" component={StreamView} />
      <Route path={["/jetstream", "/firehose", "/spacedust"]} component={LegacyStreamRedirect} />
      <Route path="/labels" component={LegacyLabelsRedirect} />
      <Route path="/car" component={CarView}>
        <Route path="/" />
        <Route path="/:collection" />
        <Route path="/:collection/:rkey" />
      </Route>
      <Route path="/account/add" component={AccountLoginView} />
      <Route path="/account/:did/permissions" component={AccountPermissionsView} />
      <Route path="/spaces" component={SpacesLayout} />
      <Route
        path="/spaces/:spaceAuthority/space/:spaceType/:skey/*spaceRest"
        component={LegacySpaceRedirect}
      />
      <Route
        path="/:spaceScheme/:spaceAuthority/:spaceType/:skey"
        matchFilters={{ spaceScheme: ["at:space"] }}
        component={SpaceRouteLayout}
      >
        <Route path="/" />
        <Route path="/:spaceRepo" component={SpaceRepoLayout}>
          <Route path="/" />
          <Route path="/blob/:cid" component={SpaceBlobView} />
          <Route path="/:collection" component={SpaceCollectionLayout}>
            <Route path="/" />
            <Route path="/:rkey" component={SpaceRecordView} />
          </Route>
        </Route>
      </Route>
      {/* Space pages used to sit under the form space URIs had earlier in the alpha. */}
      <Route
        path="/:pds/:spaceAuthority/space/:spaceType/:skey"
        matchFilters={{ pds: ["at:"] }}
        component={LegacySpaceRedirect}
      >
        <Route path="/" />
        <Route path="/:spaceRepo" />
        <Route path="/:spaceRepo/blob/:cid" />
        <Route path="/:spaceRepo/:collection" />
        <Route path="/:spaceRepo/:collection/:rkey" />
      </Route>
      <Route path="/settings" component={Settings} />
      <Route path="/lexicon/:nsid" component={LexiconRedirect} />
      <Route path="/:pds" component={PdsLayout}>
        <Route path="/" />
        <Route path="/:repo" component={RepoLayout} preload={repoPreload}>
          <Route path="/" />
          <Route path="/blob/:cid" component={BlobDebugView} />
          <Route path="/:collection" component={CollectionLayout}>
            <Route path="/" />
            <Route path="/:rkey" component={RecordView} />
          </Route>
        </Route>
      </Route>
    </Router>
  ),
  document.getElementById("root") as HTMLElement,
);
