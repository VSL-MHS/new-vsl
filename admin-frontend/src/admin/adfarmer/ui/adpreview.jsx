import React, { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { loadAdPreview } from "../lib/store.js";
import { Empty, Modal, Notice } from "./bits.jsx";
import AdCard from "./adcard.jsx";

/* -------------------------------------------------------------------------
   The ad, playing

   Meta renders it and hands back a frame; nothing is downloaded, cached or
   re-hosted here. That is not laziness — a copy of the video would be a copy
   of whatever the creative was on the day it was taken, and the whole point
   of looking is to see what is running now.
   ------------------------------------------------------------------------- */

function AdPreview({ ad, onClose }) {
  const [state, setState] = useState({ status: "loading" });
  /* THE FRAME PLAYS FOR A SIGNED-IN BROWSER, AND A PHONE IS NOT ONE.

     Meta's preview is an iframe it authenticates: the still inside it is
     public and the video is not, so it plays only for a browser carrying a
     Meta session. A phone carries none into a third-party frame — every
     mobile browser blocks that — so the same ad played on the signed-in
     desktop and never on the phone beside it. Taking the sandbox off and
     granting every permission the player could want changed nothing, which
     is how we know it was never ours to fix in the frame.

     So the video is asked for separately and played here: a signed URL of
     its own, the one Ads Manager's player uses, needing no session at all.
     The frame is still the better LOOK at the ad — the copy above it, the
     button under it, the thing as somebody scrolling sees it — so it is one
     press away rather than gone, and it is what an ad with no video to find
     still shows. */
  const [asAd, setAsAd] = useState(false);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    setAsAd(false);
    loadAdPreview(ad.number)
      .then((p) => alive && setState({ status: "ok", ...p }))
      .catch((err) => alive && setState({ status: "error", message: String(err.message || err) }));
    return () => {
      alive = false;
    };
  }, [ad.number]);

  const video = state.video?.source ? state.video : null;
  const showFrame = !video || asAd;

  return (
    <Modal title={`${ad.number} — ${ad.adName || ""}`} onClose={onClose} wide>
      {state.status === "loading" && <Empty>Asking Meta for the ad…</Empty>}

      {state.status === "error" && (
        <Notice tone="warn" icon={<AlertTriangle size={14} />}>
          <strong>Meta would not render this one.</strong> {state.message}
        </Notice>
      )}

      {state.status === "ok" && (
        <div className="stack">
          {showFrame ? (
            <iframe
              title={`${ad.number} preview`}
              src={state.src}
              className="adpreview"
              /* Meta's frame runs its own player. Nothing here needs to reach
                 back into this page, so it is not allowed to. Presentation is
                 for the player's fullscreen button, and `allow` is the
                 permissions policy its video needs — neither is what stopped
                 it playing, but without them it could not play even signed in. */
              sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
              allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
              referrerPolicy="no-referrer"
            />
          ) : (
            <AdCard video={video} number={ad.number} />
          )}

          <p className="row adpreview__foot">
            <span className="adpreview__said">
              {video && !asAd
                ? "The ad as it runs, drawn here and played from the creative's own file — no Meta sign-in, so it plays on a phone."
                : `Rendered by Meta as ${String(state.format || "").replace(/_/g, " ").toLowerCase()}. Live from the account, so it changes when the creative does.`}
              {showFrame && " If it will not play, this browser is not signed in to Meta."}
            </span>

            {video && (
              <button type="button" className="btn btn--quiet btn--sm" onClick={() => setAsAd((v) => !v)}>
                {asAd ? "Play it here" : "See it as the ad"}
              </button>
            )}

            <a
              className="adpreview__out"
              href={state.src}
              target="_blank"
              rel="noreferrer"
              title="Open Meta's own preview in a new tab, where a signed-in browser plays the video"
            >
              Open on Meta <ExternalLink size={12} />
            </a>
          </p>
        </div>
      )}
    </Modal>
  );
}

export default AdPreview;
