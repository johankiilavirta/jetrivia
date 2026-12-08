import { memo, useEffect, useRef } from 'react';
import {
  FLASH_MS,
  HOLD_MS,
  LIGHT_COUNT,
  LIGHTS_REST_BOTTOM,
  LIGHTS_WIDTH_PCT,
  OFF_OPACITY,
} from './activationLightsMetrics';

export { LIGHTS_REST_BOTTOM, LIGHTS_WIDTH_PCT } from './activationLightsMetrics';

interface ActivationLightsProps {
  lights?: {
    deadline: number;
    durationMs: number;
    flash: boolean;
  } | null | undefined;
}

/**
 * Web rendition of the activation lights. Same look and timeline as the
 * native implementation, but react-native-web can't use the native
 * animation driver, and JS-driving 86 lamp opacities per frame cost about
 * a third of phone-class frames during the drain. Instead the whole
 * timeline — pop, hold, tier-by-tier extinguish — is scheduled up front
 * as CSS transitions with per-lamp delays: the compositor runs every
 * frame and the JS thread does nothing at all while the strip drains.
 */
export const ActivationLights = memo(function ActivationLights({ lights }: ActivationLightsProps) {
  const bandRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);

  // The window is compared by value: parents rebuild the prop object, and
  // rescheduling on a phantom "new window" would restart the pop.
  const lightsKey = lights ? `${lights.deadline}/${lights.durationMs}/${lights.flash}` : null;
  const lightsRef = useRef(lights);
  lightsRef.current = lights;

  useEffect(() => {
    const band = bandRef.current;
    const row = rowRef.current;
    if (!band || !row) return;

    const win = lightsRef.current;
    if (!win) {
      band.style.transition = 'opacity 350ms';
      band.style.opacity = '0';
      return;
    }
    const { deadline, flash } = win;

    band.style.transition = 'none';
    band.style.opacity = '1';

    row.style.transition = 'none';
    row.style.opacity = '1';

    const lamps = row.children as HTMLCollectionOf<HTMLElement>;
    for (let i = 0; i < lamps.length; i++) {
      lamps[i]!.style.transition = 'none';
      lamps[i]!.style.opacity = '1';
    }
    const holdMs = flash ? FLASH_MS : HOLD_MS;
    const drainMs = Math.max(0, deadline - Date.now() - holdMs);
    const tiers = Math.ceil(LIGHT_COUNT / 2);
    const tierMs = drainMs / tiers;
    for (let i = 0; i < lamps.length; i++) {
      const edgeDistance = Math.min(i, LIGHT_COUNT - 1 - i);
      const delay = holdMs + edgeDistance * tierMs;
      lamps[i]!.style.transition = `opacity ${Math.max(1, tierMs)}ms linear ${delay}ms`;
      lamps[i]!.style.opacity = String(OFF_OPACITY);
    }
  }, [lightsKey]);

  return (
    <div ref={bandRef} style={bandStyle}>
      <div ref={rowRef} style={rowStyle}>
        {Array.from({ length: LIGHT_COUNT }, (_, i) => (
          <div key={i} style={lampStyle} />
        ))}
      </div>
    </div>
  );
});

const bandStyle: React.CSSProperties = {
  position: 'absolute',
  left: 0,
  right: 0,
  bottom: LIGHTS_REST_BOTTOM,
  display: 'flex',
  justifyContent: 'center',
  pointerEvents: 'none',
  opacity: 0,
};

const rowStyle: React.CSSProperties = {
  width: `${LIGHTS_WIDTH_PCT * 100}%`,
  display: 'flex',
  flexDirection: 'row',
  justifyContent: 'space-between',
};

const lampStyle: React.CSSProperties = {
  width: 2,
  height: 2,
  backgroundColor: '#FFFFFF',
  boxShadow: '0 0 3px #0088FF',
};
