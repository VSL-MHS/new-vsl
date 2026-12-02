import Select from '../../Select.jsx'
import React, { useRef, useState } from "react";
import { cx } from "./bits.jsx";

/* ==========================================================================
   A LIST THAT LEARNS, PICKED FROM RATHER THAN TYPED INTO

   Ten editors hand in work every week and their names are the same ten names
   every week. A text box with a datalist behind it technically offers them —
   but only once somebody starts typing, and only if they start typing the
   right letters, so in practice it is a text box, and a text box collects
   Rahul, rahul and Rahul. before anybody notices.

   A list cannot be typed wrong. The eleventh editor goes in through the last
   option, and is on the list from then on, so the list keeps itself and there
   is no screen anywhere for maintaining one.

   A VALUE NOT ON THE LIST IS STILL SHOWN. Something recorded before the list
   existed, or spelled differently by somebody else, appears as its own option
   rather than vanishing when the box is rendered — a control that silently
   drops what it was given is worse than a text box.
   ========================================================================== */

const NEW = "\u0000new";

export default function PickOrAdd({ value, options, onChange, none = "—", addLabel = "Someone new…", placeholder, className, title }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const box = useRef(null);

  if (adding) {
    const commit = () => {
      const next = text.trim();
      setAdding(false);
      setText("");
      if (next !== (value || "")) onChange(next);
    };
    return (
      <input
        ref={box}
        autoFocus
        className={cx("input", className)}
        placeholder={placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
          /* Escape leaves it as it was. Somebody who opened this by mistake
             should not have to clear a box to get their list back. */
          if (e.key === "Escape") {
            setText("");
            setAdding(false);
          }
        }}
      />
    );
  }

  const known = options || [];
  const held = String(value || "").trim();
  const list = held && !known.includes(held) ? [held, ...known] : known;

  return (
    <Select
      className={cx("select", className)}
      title={title}
      value={held}
      onChange={(e) => {
        if (e.target.value === NEW) {
          setText("");
          setAdding(true);
          return;
        }
        onChange(e.target.value);
      }}
    >
      <option value="">{none}</option>
      {list.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
      <option value={NEW}>+ {addLabel}</option>
    </Select>
  );
}
