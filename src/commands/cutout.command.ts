import { canRemoveBackground, removeBackground } from "../app/cutout";
import { defineCommand } from "./types";

export default [
  defineCommand({
    id: "layer.remove-background",
    label: "Remove background",
    run: async () => {
      await removeBackground();
    },
    enabled: canRemoveBackground,
  }),
];
