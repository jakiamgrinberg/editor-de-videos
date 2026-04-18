import React from "react";
import { AbsoluteFill, Series } from "remotion";
import { Slide } from "./Slide";

// Cada sessão aponta para os vídeos reais em public/input/<pasta>/
// O Slide usa o primeiro vídeo da lista como background
const SLIDES = [
  {
    overlay: "S0_resumo_semana.png",
    videos: [
      "input/S0_resumo_semana/DJI_20260330202202_0277_D.MP4",
      "input/S0_resumo_semana/DJI_20260330202946_0279_D.MP4",
      "input/S0_resumo_semana/DJI_20260330203945_0280_D.MP4",
      "input/S0_resumo_semana/DJI_20260330204839_0281_D.MP4",
    ],
    videoStartSec: 2,
  },
  {
    overlay: "S1_seg_forca_superiores.png",
    videos: [
      "input/S1_seg_forca_superiores/DJI_20260330202202_0277_D.MP4",
      "input/S1_seg_forca_superiores/DJI_20260330202946_0279_D.MP4",
      "input/S1_seg_forca_superiores/DJI_20260330203945_0280_D.MP4",
      "input/S1_seg_forca_superiores/DJI_20260330204839_0281_D.MP4",
    ],
    videoStartSec: 2,
  },
  {
    overlay: "S2_ter_corrida_regenerativo.png",
    videos: [
      "input/S2_ter_corrida_regenerativo/DJI_20260319173613_0086_D.MP4",
      "input/S2_ter_corrida_regenerativo/DJI_20260319173724_0088_D.MP4",
      "input/S2_ter_corrida_regenerativo/DJI_20260319173827_0089_D.MP4",
      "input/S2_ter_corrida_regenerativo/DJI_20260319174423_0090_D.MP4",
      "input/S2_ter_corrida_regenerativo/DJI_20260319175625_0094_D.MP4",
      "input/S2_ter_corrida_regenerativo/DJI_20260319180517_0097_D.MP4",
    ],
    videoStartSec: 2,
  },
  {
    overlay: "S3_ter_forca_pernas.png",
    videos: [
      "input/S3_ter_forca_pernas/DJI_20260324191523_0144_D.MP4",
      "input/S3_ter_forca_pernas/DJI_20260324193155_0145_D.MP4",
      "input/S3_ter_forca_pernas/DJI_20260324194036_0146_D.MP4",
      "input/S3_ter_forca_pernas/DJI_20260324194332_0147_D.MP4",
    ],
    videoStartSec: 2,
  },
  {
    overlay: "S4_qua_corrida_lad.png",
    videos: [
      "input/S4_qua_corrida_lad/DJI_20260408172029_0317_D.MP4",
      "input/S4_qua_corrida_lad/DJI_20260408173058_0318_D.MP4",
      "input/S4_qua_corrida_lad/DJI_20260408175430_0319_D.MP4",
      "input/S4_qua_corrida_lad/DJI_20260408175613_0320_D.MP4",
      "input/S4_qua_corrida_lad/DJI_20260408180516_0321_D.MP4",
      "input/S4_qua_corrida_lad/DJI_20260408184209_0322_D.MP4",
    ],
    videoStartSec: 2,
  },
  {
    overlay: "S5_qui_corrida_z2.png",
    videos: [
      "input/S5_qui_corrida_z2/DJI_20260407171534_0312_D.MP4",
      "input/S5_qui_corrida_z2/DJI_20260407173124_0313_D.MP4",
      "input/S5_qui_corrida_z2/DJI_20260407173139_0314_D.MP4",
      "input/S5_qui_corrida_z2/DJI_20260407173522_0315_D.MP4",
    ],
    videoStartSec: 2,
  },
  {
    overlay: "S6_qui_forca_pliometria.png",
    videos: [
      "input/S6_qui_forca_pliometria/DJI_20260402192648_0283_D.MP4",
      "input/S6_qui_forca_pliometria/DJI_20260402193206_0284_D.MP4",
      "input/S6_qui_forca_pliometria/DJI_20260402193557_0285_D.MP4",
      "input/S6_qui_forca_pliometria/DJI_20260402193907_0286_D.MP4",
      "input/S6_qui_forca_pliometria/DJI_20260402194326_0287_D.MP4",
      "input/S6_qui_forca_pliometria/DJI_20260402194439_0288_D.MP4",
      "input/S6_qui_forca_pliometria/DJI_20260402195243_0289_D.MP4",
      "input/S6_qui_forca_pliometria/DJI_20260402195633_0290_D.MP4",
      "input/S6_qui_forca_pliometria/DJI_20260402195842_0291_D.MP4",
    ],
    videoStartSec: 2,
  },
  {
    overlay: "S7_sab_corrida_longao1.png",
    videos: [
      "input/S7_sab_corrida_longao1/DJI_20260411051414_0323_D.MP4",
      "input/S7_sab_corrida_longao1/DJI_20260411051737_0325_D.MP4",
      "input/S7_sab_corrida_longao1/DJI_20260411052145_0326_D.MP4",
      "input/S7_sab_corrida_longao1/DJI_20260411052351_0327_D.MP4",
      "input/S7_sab_corrida_longao1/DJI_20260411052508_0328_D.MP4",
      "input/S7_sab_corrida_longao1/DJI_20260411052808_0330_D.MP4",
      "input/S7_sab_corrida_longao1/DJI_20260411053209_0331_D.MP4",
      "input/S7_sab_corrida_longao1/DJI_20260411053338_0332_D.MP4",
    ],
    videoStartSec: 2,
  },
  {
    overlay: "S8_dom_corrida_longao2.png",
    videos: [
      "input/S8_dom_corrida_longao2/DJI_20260412185200_0004_D.MP4",
      "input/S8_dom_corrida_longao2/DJI_20260412193919_0010_D.MP4",
      "input/S8_dom_corrida_longao2/DJI_20260412200905_0013_D.MP4",
      "input/S8_dom_corrida_longao2/DJI_20260412201436_0016_D.MP4",
      "input/S8_dom_corrida_longao2/DJI_20260412202412_0019_D.MP4",
      "input/S8_dom_corrida_longao2/DJI_20260412202747_0020_D.MP4",
      "input/S8_dom_corrida_longao2/DJI_20260412203350_0024_D.MP4",
    ],
    videoStartSec: 2,
  },
];

export const SLIDES_DATA = SLIDES;

export const Carousel: React.FC = () => {
  return (
    <AbsoluteFill>
      <Series>
        {SLIDES.map((slide, i) => (
          <Series.Sequence key={i} durationInFrames={90}>
            <Slide
              overlayFile={slide.overlay}
              videos={slide.videos}
              videoStartSec={slide.videoStartSec}
            />
          </Series.Sequence>
        ))}
      </Series>
    </AbsoluteFill>
  );
};
