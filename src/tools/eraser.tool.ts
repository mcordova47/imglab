import { brushTool } from "./brushTool";

/** Erase paint, or hide parts of a layer through its mask. See src/tools/brushTool.tsx. */
export default brushTool("eraser", { id: "eraser", label: "Eraser", shortcut: "e", order: 15 });
