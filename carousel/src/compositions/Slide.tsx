import React from "react";
import {
  AbsoluteFill,
  OffthreadVideo,
  Img,
  interpolate,
  useCurrentFrame,
  staticFile,
} from "remotion";

interface SlideProps {
  overlayFile: string;
  /** Caminhos relativos à pasta public/, ex: "input/S1_seg_forca_superiores/DJI_xxx.MP4" */
  videos: string[];
  /** Seconds into the first video to start */
  videoStartSec?: number;
}

export const Slide: React.FC<SlideProps> = ({
  overlayFile,
  videos,
  videoStartSec = 0,
}) => {
  const frame = useCurrentFrame();

  const scale = interpolate(frame, [0, 90], [1.0, 1.05], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const opacity = interpolate(frame, [0, 15], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Usa o primeiro vídeo do array
  const videoSrc = videos[0];

  return (
    <AbsoluteFill style={{ backgroundColor: "#000", overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          opacity,
          transform: `scale(${scale})`,
          transformOrigin: "center center",
        }}
      >
        <OffthreadVideo
          src={staticFile(videoSrc)}
          startFrom={Math.round(videoStartSec * 30)}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
          }}
          muted
        />
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          background:
            "linear-gradient(to bottom, rgba(0,0,0,0.15) 0%, rgba(0,0,0,0) 40%, rgba(0,0,0,0.55) 100%)",
        }}
      />

      <AbsoluteFill>
        <Img
          src={staticFile(`overlays/${overlayFile}`)}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "contain",
          }}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
