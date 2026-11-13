import { EventEmitter } from 'node:events';

// banned(userIds) · user-changed(userId) · groups-changed(userIds | null for everyone) · group-deleted(groupId)
export const bus = new EventEmitter();
