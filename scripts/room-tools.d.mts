export declare const roomTools: { name: 'board_room_read' | 'board_room_post' | 'board_room_needs_you'; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, boolean> }[];
export declare const roomToolAction: (name: string) => 'rooms/read' | 'rooms/post' | 'rooms/needs-you' | null;
