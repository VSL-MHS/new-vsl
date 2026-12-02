import React from "react";

/* =========================================================================
   THE AD AS SOMEBODY SCROLLING MEETS IT

   Meta's own preview is an iframe Meta authenticates, and a phone carries no
   Meta session into a third-party frame — so on a phone that frame shows a
   still and plays nothing. The video has a signed source of its own, which
   plays anywhere, but a bare player in a black box is not the ad: the ad is
   the page's name, the copy above the video, the headline and the button
   under it, in that order and at that size.

   So the frame's own shape is drawn here, round a player that works. It is
   deliberately not a pixel copy of Meta's chrome — a near-miss of somebody
   else's interface reads as a bug — it is the same things in the same order,
   in this app's own hand.

   Every part is optional. A creative with no copy, no headline, no button or
   no page name draws without them rather than drawing a gap.
   ========================================================================= */

function AdCard({ video, number, onFull }) {
  const card = video?.card || {};
  return (
    <div className="adcard">
      {(card.page || card.pagePicture) && (
        <div className="adcard__top">
          {card.pagePicture ? (
            <img className="adcard__avatar" src={card.pagePicture} alt="" />
          ) : (
            <span className="adcard__avatar adcard__avatar--none" aria-hidden="true" />
          )}
          <span className="adcard__who">
            <b>{card.page}</b>
            <i>Ad</i>
          </span>
        </div>
      )}

      {card.message && <p className="adcard__says">{card.message}</p>}

      <video
        key={video.source}
        className="adcard__video"
        src={video.source}
        poster={video.poster || undefined}
        controls
        playsInline
        preload="metadata"
        title={`${number} as it runs`}
      />

      {(card.title || card.description || card.cta) && (
        <div className="adcard__foot">
          <span className="adcard__head">
            {card.title && <b>{card.title}</b>}
            {card.description && <i>{card.description}</i>}
          </span>
          {card.cta && <span className="adcard__cta">{card.cta}</span>}
        </div>
      )}

      {onFull && (
        <button type="button" className="adcard__full" onClick={onFull} title="Watch it full size">
          Full size
        </button>
      )}
    </div>
  );
}

export default AdCard;
