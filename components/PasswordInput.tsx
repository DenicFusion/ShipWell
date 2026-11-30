import React, { useState } from "react";
import { Eye, EyeOff } from "lucide-react";

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">;

/** Password field with a show/hide eye button. */
export function PasswordInput({ className = "field", style, ...rest }: Props) {
  const [show, setShow] = useState(false);
  return (
    <div style={{ position: "relative", minWidth: 0 }}>
      <input
        {...rest}
        className={className}
        type={show ? "text" : "password"}
        style={{ ...style, paddingRight: 48, width: "100%" }}
      />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? "Hide password" : "Show password"}
        title={show ? "Hide password" : "Show password"}
        style={{
          position: "absolute",
          right: 6,
          top: "50%",
          transform: "translateY(-50%)",
          width: 38,
          height: 38,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "transparent",
          border: 0,
          color: "var(--muted, #94A3B8)",
          cursor: "pointer",
        }}
      >
        {show ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
      </button>
    </div>
  );
}
