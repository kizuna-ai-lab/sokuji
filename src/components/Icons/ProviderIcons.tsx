import React from 'react';

interface IconProps {
  size?: string | number;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * OpenAI logo from LobeHub icons (monochrome - OpenAI brand has no color variant)
 * @see https://lobehub.com/icons/openai
 */
export const OpenAIIcon: React.FC<IconProps> = ({ size = 24, className, style }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    fillRule="evenodd"
    className={className}
    style={style}
  >
    <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
  </svg>
);

/**
 * Google Gemini colored star from LobeHub icons
 * @see https://lobehub.com/icons/gemini
 */
export const GeminiIcon: React.FC<IconProps> = ({ size = 24, className, style }) => {
  const uid = React.useId?.() || Math.random().toString(36).slice(2);
  const fill0 = `gemini-fill-0-${uid}`;
  const fill1 = `gemini-fill-1-${uid}`;
  const fill2 = `gemini-fill-2-${uid}`;
  const starPath = 'M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      style={style}
    >
      <path d={starPath} fill="#3186FF" />
      <path d={starPath} fill={`url(#${fill0})`} />
      <path d={starPath} fill={`url(#${fill1})`} />
      <path d={starPath} fill={`url(#${fill2})`} />
      <defs>
        <linearGradient id={fill0} x1="7" x2="11" y1="15.5" y2="12" gradientUnits="userSpaceOnUse">
          <stop stopColor="#08B962" />
          <stop offset="1" stopColor="#08B962" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={fill1} x1="8" x2="11.5" y1="5.5" y2="11" gradientUnits="userSpaceOnUse">
          <stop stopColor="#F94543" />
          <stop offset="1" stopColor="#F94543" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={fill2} x1="3.5" x2="17.5" y1="13.5" y2="12" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FABC12" />
          <stop offset=".46" stopColor="#FABC12" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
};

/**
 * Palabra.ai official colored "P" logo (from palabra.ai website)
 * Not available in LobeHub icons
 */
export const PalabraAIIcon: React.FC<IconProps> = ({ size = 24, className, style }) => {
  const uid = React.useId?.() || Math.random().toString(36).slice(2);
  const gradientId = `palabra-grad-${uid}`;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 33 38"
      fill="none"
      className={className}
      style={style}
    >
      <path
        d="M32.9937 5.754V17.529c0 3.023-2.357 5.473-5.265 5.473H17.97l5.534-8.685H15.013L21.814.281h5.915c2.908 0 5.265 2.453 5.265 5.473Z"
        fill={`url(#${gradientId})`}
      />
      <path
        d="M23.503 14.32 17.97 23.005 8.55 37.784V23.027H5.265C2.351 23.023-.009 20.564 0 17.536L.03 5.738C.042 2.725 2.399.281 5.295.281H21.814L15.016 14.32h8.49Z"
        fill="#F84C1B"
      />
      <defs>
        <linearGradient id={gradientId} x1="30.879" y1="21.925" x2="17.772" y2="3.097" gradientUnits="userSpaceOnUse">
          <stop stopColor="#222AC1" />
          <stop offset="1" stopColor="#161377" />
        </linearGradient>
      </defs>
    </svg>
  );
};

/** Kizuna AI logo - uses the project's own brand icon (not in LobeHub) */
export const KizunaAIIcon: React.FC<IconProps> = ({ size = 24, className, style }) => (
  <img
    src={new URL('../../assets/logo.png', import.meta.url).href}
    alt="Kizuna AI"
    width={size}
    height={size}
    className={className}
    style={{ borderRadius: '4px', objectFit: 'contain', ...style }}
  />
);

/**
 * Volcengine (火山引擎) colored mountain logo from LobeHub icons
 * @see https://lobehub.com/icons/volcengine
 */
export const VolcengineIcon: React.FC<IconProps> = ({ size = 24, className, style }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    className={className}
    style={style}
  >
    <path d="M19.44 10.153l-2.936 11.586a.215.215 0 00.214.261h5.87a.215.215 0 00.214-.261l-2.95-11.586a.214.214 0 00-.412 0zM3.28 12.778l-2.275 8.96A.214.214 0 001.22 22h4.532a.212.212 0 00.214-.165.214.214 0 000-.097l-2.276-8.96a.214.214 0 00-.41 0z" fill="#00E5E5" />
    <path d="M7.29 5.359L3.148 21.738a.215.215 0 00.203.261h8.29a.214.214 0 00.215-.261L7.7 5.358a.214.214 0 00-.41 0z" fill="#006EFF" />
    <path d="M14.44.15a.214.214 0 00-.41 0L8.366 21.739a.214.214 0 00.214.261H19.9a.216.216 0 00.171-.078.214.214 0 00.044-.183L14.439.15z" fill="#006EFF" />
    <path d="M10.278 7.741L6.685 21.736a.214.214 0 00.214.264h7.17a.215.215 0 00.214-.264L10.688 7.741a.214.214 0 00-.41 0z" fill="#00E5E5" />
  </svg>
);

/**
 * Official Soniox brand mark — the navy "S" on a white rounded square, taken
 * verbatim from soniox.com/icons/favicon.svg. The white badge keeps the navy
 * glyph legible on the dark provider list (a bare navy S would sink into it).
 */
export const SonioxIcon: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 1024 1024"
    fill="none"
    className={className}
    style={style}
  >
    <rect width="1024" height="1024" rx="212" fill="#fff" />
    <path
      d="M221 759.071L307.504 618.58C383.282 668.755 466.326 694.362 534.491 694.362C574.629 694.362 592.968 682.251 592.968 659.066V656.644C592.968 631.037 556.29 619.964 486.741 600.24C356.293 565.982 252.488 522.035 252.488 388.81V386.042C252.488 245.551 364.943 167 517.19 167C613.729 167 713.728 195.029 789.505 244.167L710.268 390.887C641.756 352.822 567.363 329.638 515.114 329.638C479.82 329.638 461.482 343.133 461.482 361.473V363.896C461.482 389.503 499.197 401.96 568.747 422.722C699.195 459.402 803 504.733 803 633.113V635.536C803 781.218 694.351 857 533.107 857C422.382 856.654 312.694 825.164 221 759.071Z"
      fill="#263971"
    />
  </svg>
);

/* ------------------------------------------------------------------------ *
 * Kizuna-hosted composites — "Kizuna AI, powered by <vendor>"
 * ------------------------------------------------------------------------ */

/**
 * Badge edge as a fraction of the icon's edge — 14px at the 24px selected row,
 * 12px in the 20px dropdown rows.
 *
 * What the badge eats as it grows is the three motion strokes at the top right
 * of the Kizuna mark: at 0.52 it covers the lowest one, at 0.58 two of three,
 * and past ~0.64 it takes all three and starts clipping the signature stroke
 * itself. 0.58 is therefore the ceiling — the strokes are decorative, the
 * signature is the identity, and the identity stays whole.
 *
 * There is a second ceiling and it is the reason this is a badge at all: BYOK
 * Soniox sits in the same list as the managed twin, and the Kizuna mark being
 * the dominant one is what keeps those two rows apart. Enlarging the badge
 * walks toward the inverted design, so it does not get to grow freely.
 */
export const HOSTED_BADGE_RATIO = 0.58;

/** Mirrors $bg-surface in Settings/shared/_variables.scss. */
const BADGE_RING = '#252525';

interface HostedBadgeOptions {
  /**
   * Vendor marks with a transparent background need an opaque plate to read
   * over the Kizuna artwork. Soniox's own mark is already a white square.
   * `true` is a white plate; a string is the plate's CSS background.
   */
  plate?: boolean | string;
  /** A plated mark's share of the badge's edge; 0.7 unless given. */
  inset?: number;
  /** Forced onto marks painted with `currentColor` — see below. */
  color?: string;
}

/**
 * Composes a Kizuna-managed provider's mark: the Kizuna logo carries the
 * identity at full size, and the third-party engine it runs on rides along as
 * a ringed corner badge. Without this the three managed twins all render the
 * bare Kizuna logo and are indistinguishable in the provider dropdown.
 */
export function kizunaHostedIcon(
  VendorIcon: React.FC<IconProps>,
  { plate = false, inset = 0.7, color }: HostedBadgeOptions = {},
): React.FC<IconProps> {
  const plateBackground = plate === true ? '#fff' : plate || undefined;
  const HostedIcon: React.FC<IconProps> = ({ size = 24, className, style }) => {
    // Sizes stay CSS dimensions rather than becoming numbers. IconProps.size is
    // `string | number` and every other icon in this file hands the value
    // straight to the svg's width/height, so `1em` and `100%` work there;
    // parsing it here turned `1em` into 1, i.e. a one-pixel badge. calc() keeps
    // the arithmetic without leaving CSS.
    const edge = typeof size === 'number' ? `${size}px` : size;
    const badge = `calc(${edge} * ${HOSTED_BADGE_RATIO})`;
    // A plated mark is inset inside its plate; a bare one fills the badge.
    // Soniox's own mark is already a rounded square, and the plate's radius is
    // a percentage of its own box, so the badge reads as one shape either way.
    const mark = plateBackground ? `calc(${badge} * ${inset})` : badge;

    return (
      <span
        className={['hosted-provider-icon', className].filter(Boolean).join(' ')}
        style={{
          position: 'relative',
          display: 'inline-block',
          width: edge,
          height: edge,
          flexShrink: 0,
          ...style,
        }}
      >
        <KizunaAIIcon size={edge} />
        <span
          className="hosted-provider-icon__badge"
          style={{
            position: 'absolute',
            right: 0,
            bottom: 0,
            width: badge,
            height: badge,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: '22%',
            // Separates the badge from the artwork behind it. The badge sits
            // over the logo rather than the panel, so a fixed neutral holds up
            // through the row's hover state too.
            boxShadow: `0 0 0 1.5px ${BADGE_RING}`,
            ...(plateBackground ? { background: plateBackground } : null),
          }}
        >
          <VendorIcon
            size={mark}
            style={{
              // Inline, not via the svg's width/height attributes:
              // `.provider-icon svg { width: 24px }` in Settings.scss outranks
              // those attributes and would stretch the badge to full size,
              // burying the Kizuna logo. Inline styles outrank the stylesheet.
              width: mark,
              height: mark,
              display: 'block',
              // `.provider-icon { color: $text-muted }` cascades in here and
              // would paint a currentColor mark #888 on a white plate.
              ...(color ? { color } : null),
            }}
          />
        </span>
      </span>
    );
  };
  HostedIcon.displayName = `KizunaHosted(${VendorIcon.displayName || VendorIcon.name || 'Vendor'})`;
  return HostedIcon;
}


/** Kizuna AI's notes, written by OpenAI (owner, 2026-11-18): OpenAI's glyph in black on a white plate. */
export const KizunaOpenAIIcon = kizunaHostedIcon(OpenAIIcon, { plate: true, color: '#000' });

/** Qwen's glyph (@lobehub/icons-static-svg 1.70.0, `qwen-color.svg` / `qwen.svg`, MIT). */
const QWEN_PATH =
  'M12.604 1.34c.393.69.784 1.382 1.174 2.075a.18.18 0 00.157.091h5.552c.174 0 .322.11.446.327l1.454 2.57c.19.337.24.478.024.837-.26.43-.513.864-.76 1.3l-.367.658c-.106.196-.223.28-.04.512l2.652 4.637c.172.301.111.494-.043.77-.437.785-.882 1.564-1.335 2.34-.159.272-.352.375-.68.37-.777-.016-1.552-.01-2.327.016a.099.099 0 00-.081.05 575.097 575.097 0 01-2.705 4.74c-.169.293-.38.363-.725.364-.997.003-2.002.004-3.017.002a.537.537 0 01-.465-.271l-1.335-2.323a.09.09 0 00-.083-.049H4.982c-.285.03-.553-.001-.805-.092l-1.603-2.77a.543.543 0 01-.002-.54l1.207-2.12a.198.198 0 000-.197 550.951 550.951 0 01-1.875-3.272l-.79-1.395c-.16-.31-.173-.496.095-.965.465-.813.927-1.625 1.387-2.436.132-.234.304-.334.584-.335a338.3 338.3 0 012.589-.001.124.124 0 00.107-.063l2.806-4.895a.488.488 0 01.422-.246c.524-.001 1.053 0 1.583-.006L11.704 1c.341-.003.724.032.9.34zm-3.432.403a.06.06 0 00-.052.03L6.254 6.788a.157.157 0 01-.135.078H3.253c-.056 0-.07.025-.041.074l5.81 10.156c.025.042.013.062-.034.063l-2.795.015a.218.218 0 00-.2.116l-1.32 2.31c-.044.078-.021.118.068.118l5.716.008c.046 0 .08.02.104.061l1.403 2.454c.046.081.092.082.139 0l5.006-8.76.783-1.382a.055.055 0 01.096 0l1.424 2.53a.122.122 0 00.107.062l2.763-.02a.04.04 0 00.035-.02.041.041 0 000-.04l-2.9-5.086a.108.108 0 010-.113l.293-.507 1.12-1.977c.024-.041.012-.062-.035-.062H9.2c-.059 0-.073-.026-.043-.077l1.434-2.505a.107.107 0 000-.114L9.225 1.774a.06.06 0 00-.053-.031zm6.29 8.02c.046 0 .058.02.034.06l-.832 1.465-2.613 4.585a.056.056 0 01-.05.029.058.058 0 01-.05-.029L8.498 9.841c-.02-.034-.01-.052.028-.054l.216-.012 6.722-.012z';

/** Qwen's colour mark, its gradient id made unique per instance. */
export const QwenIcon: React.FC<IconProps> = ({ size = 24, className, style }) => {
  const uid = React.useId?.() || Math.random().toString(36).slice(2);
  const fill = `qwen-fill-${uid}`;
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" className={className} style={style}>
      <path d={QWEN_PATH} fill={`url(#${fill})`} fillRule="nonzero" />
      <defs>
        <linearGradient id={fill} x1="0%" x2="100%" y1="0%" y2="0%">
          <stop offset="0%" stopColor="#6336E7" stopOpacity=".84" />
          <stop offset="100%" stopColor="#6F69F7" stopOpacity=".84" />
        </linearGradient>
      </defs>
    </svg>
  );
};

/** Qwen's glyph in `currentColor`, for a plate of its own. */
export const QwenMonoIcon: React.FC<IconProps> = ({ size = 24, className, style }) => (
  <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" className={className} style={style}>
    <path d={QWEN_PATH} fill="currentColor" fillRule="nonzero" />
  </svg>
);

/** Qwen's purple, its colour mark's gradient at full opacity: the plate for Kizuna Qwen's badge. */
export const QWEN_PLATE = 'linear-gradient(90deg, #6336E7, #6F69F7)';

/**
 * Microsoft Bing colored mark from LobeHub icons
 * @see https://lobehub.com/icons/bing
 */
export const BingIcon: React.FC<IconProps> = ({ size = 24, className, style }) => {
  const uid = React.useId?.() || Math.random().toString(36).slice(2);
  const fill0 = `bing-fill-0-${uid}`;
  const fill1 = `bing-fill-1-${uid}`;
  const fill2 = `bing-fill-2-${uid}`;
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" className={className} style={style}>
      <path d="M11.97 7.569a.92.92 0 00-.805.863c-.013.195-.01.209.43 1.347 1 2.59 1.242 3.214 1.283 3.302.099.213.237.413.41.592.134.138.222.212.37.311.26.176.39.224 1.405.527.989.295 1.529.49 1.994.723.603.302 1.024.644 1.29 1.051.191.292.36.815.434 1.342.029.206.029.661 0 .847a2.491 2.491 0 01-.376 1.026c-.1.151-.065.126.081-.058.415-.52.838-1.408 1.054-2.213a6.728 6.728 0 00.102-3.012 6.626 6.626 0 00-3.291-4.53 104.157 104.157 0 00-1.322-.698l-.254-.133a737.941 737.941 0 01-1.575-.827c-.548-.29-.78-.406-.846-.426a1.376 1.376 0 00-.29-.045l-.093.01z" fill={`url(#${fill0})`} />
      <path d="M13.164 17.24a4.385 4.385 0 00-.202.125 511.45 511.45 0 00-1.795 1.115 163.087 163.087 0 01-.989.614l-.463.288a99.198 99.198 0 01-1.502.941c-.326.2-.704.334-1.09.387-.18.024-.52.024-.7 0a2.807 2.807 0 01-1.318-.538 3.665 3.665 0 01-.543-.545 2.837 2.837 0 01-.506-1.141 2.161 2.161 0 00-.041-.182c-.008-.008.006.138.032.33.027.199.085.487.147.733.482 1.907 1.85 3.457 3.705 4.195a6.31 6.31 0 001.658.412c.22.025.844.035 1.074.017 1.054-.08 1.972-.393 2.913-.992a325.28 325.28 0 01.937-.596l.384-.244.684-.435.234-.149.009-.005.025-.017.013-.007.172-.11.597-.38c.76-.481.987-.65 1.34-.998.148-.146.37-.394.381-.425.002-.007.042-.068.088-.136a2.49 2.49 0 00.373-1.023 4.181 4.181 0 000-.847 4.336 4.336 0 00-.318-1.137c-.224-.472-.7-.9-1.383-1.245a2.972 2.972 0 00-.406-.181c-.01 0-.646.392-1.413.87a7089.171 7089.171 0 00-1.658 1.031l-.439.274z" fill={`url(#${fill1})`} fillRule="nonzero" />
      <path d="M4.003 14.946l.004 3.33.042.193c.134.604.366 1.04.77 1.445a2.701 2.701 0 001.955.814c.536 0 1-.135 1.479-.43l.703-.435.556-.346V8.003c0-2.306-.004-3.675-.012-3.782a2.734 2.734 0 00-.797-1.765c-.145-.144-.268-.24-.637-.496A1780.102 1780.102 0 015.762.362C5.406.115 5.38.098 5.271.059a.943.943 0 00-1.254.696C4.003.818 4 1.659 4 6.223v5.394H4l.003 3.329z" fill={`url(#${fill2})`} fillRule="nonzero" />
      <defs>
        <radialGradient cx="93.717%" cy="77.818%" fx="93.717%" fy="77.818%" gradientTransform="scale(-1 -.7146) rotate(49.288 2.035 -2.198)" id={fill0} r="143.691%">
          <stop offset="0%" stopColor="#00CACC" />
          <stop offset="100%" stopColor="#048FCE" />
        </radialGradient>
        <radialGradient cx="13.893%" cy="71.448%" fx="13.893%" fy="71.448%" gradientTransform="scale(.6042 1) rotate(-23.34 .184 .494)" id={fill1} r="149.21%">
          <stop offset="0%" stopColor="#00BBEC" />
          <stop offset="100%" stopColor="#2756A9" />
        </radialGradient>
        <linearGradient id={fill2} x1="50%" x2="50%" y1="0%" y2="100%">
          <stop offset="0%" stopColor="#00BBEC" />
          <stop offset="100%" stopColor="#2756A9" />
        </linearGradient>
      </defs>
    </svg>
  );
};

/** Edge: LobeHub icons has no Edge mark, so Edge shows Bing's (owner, 2026-11-15). */
export const EdgeIcon = BingIcon;

/** MOSS: the mark of MOSI's own platform (platform.moss.cn), verbatim. */
export const MossIcon: React.FC<IconProps> = ({ size = 24, className, style }) => (
  <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 128 128" fill="none" className={className} style={style}>
    <rect width="128" height="128" rx="28" ry="28" fill="#FAFBFC"/>
    <g transform="translate(8.0000 44.1988) scale(1.027523)">
      <path fillRule="evenodd" clipRule="evenodd" d="M31.7897 19.1844C29.6758 16.4326 27.8676 13.8021 26.265 11.4667C23.218 7.03328 21.5891 5.76809 19.6544 5.05642C16.3754 3.85976 11.9683 8.56206 3.59171 31.4937C2.69553 33.9503 2.61118 35.1048 3.13307 35.2946C3.56008 35.4527 4.15577 35.4422 4.88853 35.2893C3.70241 35.6267 2.75352 35.711 2.08929 35.4738C0.992787 35.0837 0.829367 33.5444 1.93114 30.4394C10.3552 6.66954 14.3617 -0.278483 18.3259 1.12905C20.5664 1.92506 22.9597 5.34109 26.1596 9.90106C27.9994 12.5263 30.0975 15.5206 32.6016 18.6256L31.7844 19.1791L31.7897 19.1844ZM17.9306 0.0272717C18.6106 -0.0518029 19.2907 0.0430867 19.9812 0.296126C22.791 1.3241 25.2951 4.9668 28.6425 9.8378C30.2504 12.1784 32.0638 14.8195 34.1725 17.5608L33.4134 18.0774C30.9041 14.9671 28.8007 11.9675 26.9609 9.34226C23.6556 4.63469 21.1832 1.10796 18.6528 0.211779C18.4103 0.127433 18.1731 0.0641732 17.9306 0.0272717ZM77.1996 19.1844C79.3136 16.4326 81.1217 13.8021 82.7243 11.4667C85.7713 7.03328 87.4003 5.76809 89.335 5.05642C92.6139 3.85976 97.021 8.56206 105.398 31.4937C106.294 33.9503 106.378 35.1048 105.856 35.2946C105.429 35.4527 104.834 35.4422 104.101 35.2893C105.287 35.6267 106.236 35.711 106.895 35.4738C107.991 35.0837 108.155 33.5444 107.053 30.4394C98.6341 6.66954 94.6277 -0.278483 90.6634 1.12905C88.423 1.92506 86.0296 5.34109 82.8298 9.90106C80.99 12.5263 78.8866 15.5206 76.3878 18.6256L77.2049 19.1791L77.1996 19.1844ZM91.0588 0.0272717C90.3787 -0.0518029 89.6987 0.0430867 89.0081 0.296126C86.1983 1.3241 83.6943 4.9668 80.3468 9.8378C78.739 12.1784 76.9255 14.8195 74.8168 17.5608L75.576 18.0774C78.0853 14.9671 80.1887 11.9675 82.0285 9.34226C85.3285 4.62942 87.8009 1.10796 90.3366 0.206508C90.5791 0.122161 90.8163 0.0589016 91.0588 0.0220001V0.0272717ZM54.4947 38.5419C57.1463 38.5419 59.798 37.3821 62.5919 35.0573C65.4122 32.7115 68.7334 29.1004 73.1616 24.0976C73.8627 23.3016 74.5375 22.5108 75.1859 21.7254L75.4864 21.9257C88.6391 30.6871 102.182 39.7017 106.842 37.9989C109.003 37.2082 109.652 35.0204 108.26 30.9507C109.241 34.1559 108.777 35.8428 107.232 36.3911C102.999 37.8935 89.704 28.8526 76.7884 20.0753L75.7763 19.3847C74.9592 20.3811 74.0999 21.3827 73.1932 22.3896C68.7334 27.3344 65.3964 30.898 62.5919 33.1806C59.7558 35.4949 57.1305 36.5545 54.5 36.3489C51.8694 36.5492 49.2441 35.4949 46.408 33.1806C43.6035 30.8927 40.2665 27.3344 35.8067 22.3896C34.9 21.3827 34.0407 20.3811 33.2236 19.3847L32.2114 20.0753C19.2907 28.8526 5.99557 37.8882 1.76245 36.3911C0.212584 35.8428 -0.25132 34.1506 0.734477 30.9507C-0.657237 35.0204 -0.0088244 37.2134 2.15255 37.9989C6.81268 39.7017 20.3555 30.6819 33.5083 21.9257L33.8088 21.7254C34.4572 22.5108 35.1267 23.3068 35.8331 24.0976C40.2612 29.1004 43.5824 32.7167 46.4027 35.0573C49.1967 37.3821 51.8483 38.5419 54.5 38.5419H54.4947ZM54.4947 10.4651C51.9274 10.4546 49.3706 12.073 43.3293 15.3414C41.8375 16.3641 40.1558 17.508 38.2317 18.7785C37.5622 19.2213 36.8874 19.6694 36.2126 20.1175C36.782 20.8081 37.3724 21.4987 37.9839 22.1893C42.3277 27.0972 45.5698 30.6292 48.2372 32.8485C49.2968 33.7289 50.2141 34.43 51.0523 34.9624C49.7871 34.4511 48.4639 33.6076 47.0142 32.4268C44.2677 30.1863 40.9518 26.6491 36.5237 21.7359C35.6486 20.7659 34.8156 19.7959 34.0249 18.8365C34.8789 18.2566 35.8067 17.6293 36.9138 16.8807C38.8274 15.5892 40.4985 14.4241 41.9798 13.3909C48.3269 8.96798 51.2368 6.95948 54.4947 7.33904C57.7473 6.96475 60.6572 8.96798 67.0096 13.3909C68.4962 14.4241 70.162 15.5892 72.0756 16.8807C73.1774 17.624 74.1105 18.2513 74.9645 18.8365C74.1737 19.7959 73.3408 20.7659 72.4657 21.7359C68.0322 26.6491 64.7217 30.1863 61.9751 32.4268C60.5307 33.6076 59.2075 34.4511 57.9371 34.9624C58.7753 34.43 59.6978 33.7289 60.7521 32.8485C63.4196 30.6292 66.6669 27.1024 71.0055 22.1893C71.617 21.4987 72.2074 20.8081 72.7767 20.1175C72.102 19.6694 71.4272 19.2213 70.7577 18.7785C68.8335 17.508 67.1572 16.3588 65.66 15.3414C59.6187 12.073 57.0567 10.4546 54.4947 10.4651Z" fill="#1D1819"/>
    </g>
  </svg>
);
