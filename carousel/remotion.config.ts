import { Config } from "@remotion/cli/config";
import os from "os";

Config.setConcurrency(os.cpus().length);
Config.setVideoImageFormat("jpeg");
