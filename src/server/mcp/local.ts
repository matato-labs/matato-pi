import { LocalToolError } from './localToolError.ts';
import { memoryMutateTool } from './memory.ts';
import { pdfTools } from './pdf.ts';
import { message, type McpTool } from './types.ts';

function withLocalErrors(tool: McpTool): McpTool {
  return {
    ...tool,
    async execute(args, context) {
      try {
        return await tool.execute(args, context);
      } catch (error) {
        if (error instanceof LocalToolError) return message(error.message, true);
        throw error;
      }
    },
  };
}

export const localTools: Array<McpTool> = [memoryMutateTool, ...pdfTools].map(withLocalErrors);
