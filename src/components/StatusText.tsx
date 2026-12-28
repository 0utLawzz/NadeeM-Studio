import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileEdit,
  Loader2,
  ShieldCheck,
  ShieldOff,
  Unplug,
} from 'lucide-react';
import type { ConnectionStatus, PostStatus } from '../types';

export function PostStatusLabel({ status }: { status: PostStatus }) {
  switch (status) {
    case 'draft':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
          <FileEdit className="w-3.5 h-3.5 text-slate-400" />
          Draft
        </span>
      );
    case 'in_review':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 text-amber-600" />
          In Review
        </span>
      );
    case 'approved':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 whitespace-nowrap">
          <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
          Approved
        </span>
      );
    case 'scheduled':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 text-indigo-600" />
          Scheduled
        </span>
      );
    case 'publishing':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 whitespace-nowrap">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
          Publishing
        </span>
      );
    case 'dry_run_verified':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 text-teal-600" />
          Dry-Run Verified
        </span>
      );
    case 'published':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          Published Live
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 text-red-600" />
          Needs Attention
        </span>
      );
  }
}

export function ConnectionStatusLabel({ status }: { status: ConnectionStatus }) {
  switch (status) {
    case 'verified':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          Verified
        </span>
      );
    case 'unverified':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
          Unverified Scopes
        </span>
      );
    case 'expired':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <ShieldOff className="w-3.5 h-3.5 text-red-600" />
          Token Expired
        </span>
      );
    case 'error':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 text-red-600" />
          Verification Error
        </span>
      );
    case 'disconnected':
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
          <Unplug className="w-3.5 h-3.5 text-slate-400" />
          Not Connected
        </span>
      );
  }
}
