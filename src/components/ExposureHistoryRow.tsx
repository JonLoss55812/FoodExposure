import { View, Text, TextInput, Pressable } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ExposureCard } from './ExposureCard';
import { STAGE_CONFIG, STAGE_ORDER, RATING_CONFIG } from '@/src/lib/constants';
import type { ExposureStage } from '@/src/lib/constants';
import { formatDate } from '@/src/lib/utils';

/** The four per-row exposure fields that are correctable in place. */
export type ExposureEditField = 'stage' | 'rating' | 'notes' | 'date';

export interface ExposureHistoryRowData {
  id: string;
  stage: ExposureStage;
  rating: number | null;
  notes: string | null;
  occurredAt: Date;
  mealType: string | null;
  temperature: string | null;
  texture: string | null;
  setting: string | null;
}

interface ExposureHistoryRowProps {
  exposure: ExposureHistoryRowData;
  foodName: string;
  /** Any row is saving or deleting: every row's actions are disabled. */
  rowBusy: boolean;
  /** This row's open editor, or null. The screen keeps at most one open. */
  editingField: ExposureEditField | null;
  /** This row's field being written, or null. */
  savingField: ExposureEditField | null;
  deleting: boolean;
  dateDraft: string;
  notesDraft: string;
  onChangeDateDraft: (text: string) => void;
  onChangeNotesDraft: (text: string) => void;
  /** Open this field's editor, or close it if it is the one already open. */
  onToggleEditor: (field: ExposureEditField) => void;
  onCloseEditor: () => void;
  onSelectStage: (stage: ExposureStage) => void;
  onSelectRating: (rating: number) => void;
  onSaveNotes: () => void;
  onSaveDate: () => void;
  onDelete: () => void;
}

/**
 * One food-detail history row: the exposure card, its edit/delete actions and
 * whichever inline editor is open. Presentational only — the screen owns the
 * writes, the latches and the one-editor-open rule.
 */
export function ExposureHistoryRow({
  exposure,
  foodName,
  rowBusy,
  editingField,
  savingField,
  deleting,
  dateDraft,
  notesDraft,
  onChangeDateDraft,
  onChangeNotesDraft,
  onToggleEditor,
  onCloseEditor,
  onSelectStage,
  onSelectRating,
  onSaveNotes,
  onSaveDate,
  onDelete,
}: ExposureHistoryRowProps) {
  const { theme } = useUnistyles();
  return (
    <View>
      <ExposureCard
        foodName={foodName}
        childName=""
        stage={exposure.stage}
        rating={exposure.rating ?? undefined}
        notes={exposure.notes ?? undefined}
        occurredAt={new Date(exposure.occurredAt)}
        mealType={exposure.mealType ?? undefined}
        temperature={exposure.temperature ?? undefined}
        texture={exposure.texture ?? undefined}
        setting={exposure.setting ?? undefined}
      />
      <View style={styles.exposureActions}>
        <Pressable
          style={styles.exposureAction}
          onPress={() => onToggleEditor('stage')}
          disabled={rowBusy}
          accessibilityRole="button"
          accessibilityLabel={`Change stage of ${STAGE_CONFIG[exposure.stage]?.label ?? exposure.stage} exposure from ${formatDate(new Date(exposure.occurredAt))}`}
          accessibilityState={{
            expanded: editingField === 'stage',
            disabled: rowBusy,
            busy: savingField === 'stage',
          }}
        >
          <Text style={styles.exposureActionText}>
            {savingField === 'stage' ? 'Saving…' : 'Edit stage'}
          </Text>
        </Pressable>
        <Pressable
          style={styles.exposureAction}
          onPress={() => onToggleEditor('rating')}
          disabled={rowBusy}
          accessibilityRole="button"
          accessibilityLabel={`Change rating of ${STAGE_CONFIG[exposure.stage]?.label ?? exposure.stage} exposure from ${formatDate(new Date(exposure.occurredAt))}`}
          accessibilityState={{
            expanded: editingField === 'rating',
            disabled: rowBusy,
            busy: savingField === 'rating',
          }}
        >
          <Text style={styles.exposureActionText}>
            {savingField === 'rating' ? 'Saving…' : 'Edit rating'}
          </Text>
        </Pressable>
        <Pressable
          style={styles.exposureAction}
          onPress={() => onToggleEditor('notes')}
          disabled={rowBusy}
          accessibilityRole="button"
          accessibilityLabel={`Change notes of ${STAGE_CONFIG[exposure.stage]?.label ?? exposure.stage} exposure from ${formatDate(new Date(exposure.occurredAt))}`}
          accessibilityState={{
            expanded: editingField === 'notes',
            disabled: rowBusy,
            busy: savingField === 'notes',
          }}
        >
          <Text style={styles.exposureActionText}>
            {savingField === 'notes' ? 'Saving…' : 'Edit notes'}
          </Text>
        </Pressable>
        <Pressable
          style={styles.exposureAction}
          onPress={() => onToggleEditor('date')}
          disabled={rowBusy}
          accessibilityRole="button"
          accessibilityLabel={`Change date of ${STAGE_CONFIG[exposure.stage]?.label ?? exposure.stage} exposure from ${formatDate(new Date(exposure.occurredAt))}`}
          accessibilityState={{
            expanded: editingField === 'date',
            disabled: rowBusy,
            busy: savingField === 'date',
          }}
        >
          <Text style={styles.exposureActionText}>
            {savingField === 'date' ? 'Saving…' : 'Edit date'}
          </Text>
        </Pressable>
        <Pressable
          style={styles.exposureDelete}
          onPress={onDelete}
          disabled={rowBusy}
          accessibilityRole="button"
          accessibilityLabel={`Delete ${STAGE_CONFIG[exposure.stage]?.label ?? exposure.stage} exposure from ${formatDate(new Date(exposure.occurredAt))}`}
          accessibilityState={{
            disabled: rowBusy,
            busy: deleting,
          }}
        >
          <Text style={styles.exposureDeleteText}>
            {deleting ? 'Deleting…' : 'Delete'}
          </Text>
        </Pressable>
      </View>
      {editingField === 'stage' && (
        <View style={styles.editChipRow}>
          {STAGE_ORDER.map((value) => {
            const config = STAGE_CONFIG[value];
            const isSelected = value === exposure.stage;
            return (
              <Pressable
                key={value}
                style={[
                  styles.editChip,
                  isSelected && {
                    backgroundColor: config.color + '20',
                    borderColor: config.color,
                  },
                ]}
                onPress={() => onSelectStage(value)}
                disabled={rowBusy}
                accessibilityRole="button"
                accessibilityLabel={`Set stage: ${config.label}`}
                accessibilityState={{
                  selected: isSelected,
                  disabled: rowBusy,
                }}
              >
                <Text style={styles.editChipText}>
                  {config.icon} {config.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {editingField === 'rating' && (
        <View style={styles.editChipRow}>
          {RATING_CONFIG.map((option) => {
            const isSelected = option.value === exposure.rating;
            return (
              <Pressable
                key={option.value}
                style={[
                  styles.editChip,
                  isSelected && {
                    backgroundColor: theme.colors.primaryLight,
                    borderColor: theme.colors.primaryStrong,
                  },
                ]}
                onPress={() => onSelectRating(option.value)}
                disabled={rowBusy}
                accessibilityRole="button"
                accessibilityLabel={`Set rating: ${option.label}`}
                accessibilityState={{
                  selected: isSelected,
                  disabled: rowBusy,
                }}
              >
                <Text style={styles.editChipText}>
                  {option.emoji} {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {editingField === 'date' && (
        <View style={styles.notesEditor}>
          <TextInput
            style={styles.notesInput}
            value={dateDraft}
            onChangeText={onChangeDateDraft}
            maxLength={10}
            autoCapitalize="none"
            autoFocus
            accessibilityLabel="Exposure date"
            placeholder="YYYY-MM-DD"
            placeholderTextColor={theme.colors.textTertiary}
          />
          <View style={styles.notesEditorActions}>
            <Pressable
              style={styles.textAction}
              onPress={onSaveDate}
              disabled={rowBusy}
              accessibilityRole="button"
              accessibilityLabel="Save exposure date"
              accessibilityState={{ disabled: rowBusy, busy: savingField === 'date' }}
            >
              <Text style={styles.renameAction}>
                {savingField === 'date' ? 'Saving…' : 'Save'}
              </Text>
            </Pressable>
            <Pressable
              style={styles.textAction}
              onPress={onCloseEditor}
              disabled={rowBusy}
              accessibilityRole="button"
              accessibilityLabel="Cancel editing exposure date"
            >
              <Text style={styles.renameCancel}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      )}
      {editingField === 'notes' && (
        <View style={styles.notesEditor}>
          <TextInput
            style={styles.notesInput}
            value={notesDraft}
            onChangeText={onChangeNotesDraft}
            multiline
            numberOfLines={3}
            maxLength={500}
            autoFocus
            accessibilityLabel="Exposure notes"
            placeholder="Notes (leave blank to clear)"
            placeholderTextColor={theme.colors.textTertiary}
          />
          <View style={styles.notesEditorActions}>
            <Pressable
              style={styles.textAction}
              onPress={onSaveNotes}
              disabled={rowBusy}
              accessibilityRole="button"
              accessibilityLabel="Save exposure notes"
              accessibilityState={{ disabled: rowBusy, busy: savingField === 'notes' }}
            >
              <Text style={styles.renameAction}>
                {savingField === 'notes' ? 'Saving…' : 'Save'}
              </Text>
            </Pressable>
            <Pressable
              style={styles.textAction}
              onPress={onCloseEditor}
              disabled={rowBusy}
              accessibilityRole="button"
              accessibilityLabel="Cancel editing exposure notes"
            >
              <Text style={styles.renameCancel}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  exposureActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  exposureAction: {
    alignSelf: 'flex-end',
    paddingHorizontal: theme.spacing.md,
    minHeight: 44,
    justifyContent: 'center',
  },
  exposureActionText: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: theme.colors.primaryStrong,
  },
  exposureDelete: {
    alignSelf: 'flex-end',
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: theme.spacing.xs,
    marginTop: -theme.spacing.xs,
    marginBottom: theme.spacing.sm,
    minHeight: 44,
    justifyContent: 'center',
  },
  exposureDeleteText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.error,
    fontWeight: '600',
  },
  // Floor for the text-only Save/Cancel actions: without it the tap target is
  // the line of text alone, well under 44pt.
  textAction: {
    minHeight: 44,
    justifyContent: 'center',
  },
  renameAction: {
    fontSize: theme.fontSize.md,
    fontWeight: '700',
    color: theme.colors.primaryStrong,
  },
  renameCancel: {
    fontSize: theme.fontSize.md,
    color: theme.colors.textSecondary,
  },
  editChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.sm,
    marginTop: theme.spacing.sm,
  },
  editChip: {
    paddingHorizontal: theme.spacing.md,
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  editChipText: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: theme.colors.text,
  },
  notesEditor: {
    marginTop: theme.spacing.sm,
    gap: theme.spacing.sm,
  },
  notesInput: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing.md,
    fontSize: theme.fontSize.md,
    color: theme.colors.text,
    minHeight: 80,
    textAlignVertical: 'top',
  },
  notesEditorActions: {
    flexDirection: 'row',
    gap: theme.spacing.lg,
  },
}));
