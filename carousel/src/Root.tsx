import React from "react";
import { Composition } from "remotion";
import { Carousel } from "./compositions/Carousel";
import { WeekRecap } from "./compositions/WeekRecap";

// Read recap-data.json to compute duration dynamically.
// Falls back to 450 frames (15s @ 30fps) when the file is missing.
const FPS = 30;
let recapDuration = 450;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const data = require("../public/recap-data.json");
  const n = data?.clips?.length;
  const totalSec = data?.total_duration;
  if (n > 0 && totalSec > 0) {
    const totalFrames = Math.round(totalSec * FPS);
    // Snap to exact multiple of clip count so Series fills without leftover frames
    const clipFrames = Math.floor(totalFrames / n);
    recapDuration = clipFrames * n;
  }
} catch {
  // file not yet generated — keep default
}

export const RemotionRoot: React.FC = () => {
  return (
    <>
      {/* 9 slides × 90 frames = 810 frames @ 30fps */}
      <Composition
        id="Carousel"
        component={Carousel}
        durationInFrames={810}
        fps={30}
        width={1080}
        height={1080}
      />

      {/* Resumo da semana — duração calculada a partir do recap-data.json */}
      <Composition
        id="WeekRecap"
        component={WeekRecap}
        durationInFrames={recapDuration}
        fps={30}
        width={1080}
        height={1080}
      />
    </>
  );
};
