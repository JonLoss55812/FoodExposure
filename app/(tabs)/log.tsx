import { useRef, useState, useEffect, useCallback } from 'react';
import { View, Text, ScrollView, TextInput, Pressable, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { eq, asc } from 'drizzle-orm';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';
import { ChildSelector, StageIndicator, RatingPicker, Button, EmptyState } from '@/src/components';
import { useChildStore } from '@/src/stores/child-store';
import { useAuthStore } from '@/src/stores/auth-store';
import { exposureSchema, type ExposureFormData } from '@/src/lib/validation';
import { generateId, isBeforeDateOfBirth, resolveOccurredAt } from '@/src/lib/utils';
import { resolveSelectedFoodId } from '@/src/lib/food-partition';
import { createInFlightLatch } from '@/src/lib/in-flight';
import { useScopedLoad } from '@/src/lib/use-scoped-load';
import { STAGE_CONFIG, MEAL_TYPES, TEMPERATURES, TEXTURES, SETTINGS } from '@/src/lib/constants';

// A render error here stays inside this screen, keeping the navigator (tab bar,
// modal dismiss) usable; see app/__tests__/route-error-boundaries.test.tsx.
export { RouteErrorBoundary as ErrorBoundary } from '@/src/components/RouteErrorBoundary';

export default function LogExposureScreen() {
  const router = useRouter();
  const { theme } = useUnistyles();
  const { familyId, userId } = useAuthStore();
  const { selectedChildId, selectChild, ensureSelection } = useChildStore();
  const [childrenList, setChildrenList] = useState<(typeof schema.children.$inferSelect)[]>([]);
  const [foodsList, setFoodsList] = useState<(typeof schema.foods.$inferSelect)[]>([]);
  const [showDetails, setShowDetails] = useState(false);
  const [saving, setSaving] = useState(false);
  // Synchronous re-entry guard: a double-tap on Save would otherwise insert
  // the same exposure twice, double-counting it toward the acceptance
  // threshold that is the app's core clinical metric.
  const submitLatch = useRef(createInFlightLatch()).current;

  const { control, handleSubmit, setValue, getValues, watch, reset, clearErrors, setError, formState: { errors } } = useForm<
    z.input<typeof exposureSchema>,
    unknown,
    ExposureFormData
  >({
    resolver: zodResolver(exposureSchema),
    defaultValues: {
      childId: selectedChildId || '',
      foodId: '',
      stage: 'tolerate',
      occurredOn: '',
      // Must be '' rather than absent. The post-save reset() below leaves
      // `notes` out, so it falls back to this default; with no default it
      // became undefined, and a TextInput given `value={undefined}` keeps the
      // text it last showed. After "Log Another" the old note stayed on
      // screen while the next save stored none.
      notes: '',
    },
  });

  // Derive UI selection state from the form rather than holding parallel
  // useState — the form is the single source of truth, so the chip
  // highlight and validated submit value can never disagree.
  const selectedFoodId = watch('foodId');
  const selectedStage = watch('stage');

  // Keep the form's childId in sync with the store; the form's defaultValues
  // capture selectedChildId at mount, so a child resolved later (via
  // ensureSelection) or a switch from another tab would otherwise leave
  // childId='' and silently fail validation when the user taps Save.
  // A child resolved after a failed Save must also clear "Select a child";
  // setValue does not re-validate. Clear rather than validate, so a blank id
  // on mount does not show the error before the parent has tapped Save.
  useEffect(() => {
    setValue('childId', selectedChildId || '');
    if (selectedChildId) clearErrors('childId');
  }, [selectedChildId, setValue, clearErrors]);

  const fetchData = useCallback(async () => {
    if (!familyId) return; // narrows; `enabled` gates the call
    const kids = await db.select().from(schema.children).where(eq(schema.children.familyId, familyId));
    setChildrenList(kids);
    // The store's selection is persisted and may name a child outside this
    // family (shared device, previous sign-in). Repair it against the list
    // just read, as the dashboard does, so Save can never log this family's
    // food into another family's history. The effect above syncs the form.
    ensureSelection(kids);
    const allFoods = await db.select().from(schema.foods).where(eq(schema.foods.familyId, familyId)).orderBy(asc(schema.foods.name));
    setFoodsList(allFoods);
    // A food selected before the reload may no longer exist (added then
    // deleted elsewhere). The form outlives the list, so repair the
    // selection here rather than letting Save insert an orphan exposure.
    setValue('foodId', resolveSelectedFoodId(allFoods, getValues('foodId')));
  }, [familyId, setValue, getValues, ensureSelection]);

  // Food detail's "Log Detailed Exposure" names its food. Apply it once the
  // list holds it (a just-added food arrives with the focus reload), then
  // clear the param: a tab route keeps its params, so leaving it would
  // re-select this food over a later pick or after "Log Another".
  const { foodId: requestedFoodId } = useLocalSearchParams<{ foodId?: string }>();
  useEffect(() => {
    if (!requestedFoodId || !foodsList.some((f) => f.id === requestedFoodId)) return;
    setValue('foodId', requestedFoodId);
    clearErrors('foodId');
    router.setParams({ foodId: undefined });
  }, [requestedFoodId, foodsList, setValue, clearErrors, router]);

  // The v0.5.282 rule: with nothing of this family's loaded, the empty food
  // row would say "No foods yet", and after a family switch the old chips
  // could log another family's food, so the form is replaced by an error.
  // The form never showed a spinner, so the hook's `loading` goes unused.
  const { failedForScope, reload: loadData } = useScopedLoad({
    scope: [familyId],
    enabled: Boolean(familyId),
    load: fetchData,
    onError: (err) => {
      console.error('Failed to load log data:', err);
      Alert.alert('Error', 'Failed to load data. Please try again.');
    },
  });

  // Reload on focus, not just on mount: the form's own "+ Add New" link pushes
  // the Add Food screen, and returning to a chip row that does not contain the
  // just-added food reads as the add having failed. Matches the v0.5.140 tabs.
  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData]),
  );

  const onSubmit = async (data: ExposureFormData) => {
    // The schema cannot see the child, so the birth-date bound is checked
    // here. The field sits in the collapsible details: reopen it, as the
    // invalid callback does, or Save fails with nothing on screen saying why.
    const child = childrenList.find((c) => c.id === data.childId);
    if (child && isBeforeDateOfBirth(data.occurredOn, child.dateOfBirth)) {
      setError('occurredOn', { message: `Date is before ${child.name}'s date of birth` });
      setShowDetails(true);
      return;
    }
    if (!submitLatch.tryAcquire()) return;
    setSaving(true);
    try {
      const id = generateId();
      await db.insert(schema.exposures).values({
        id,
        childId: data.childId,
        foodId: data.foodId,
        stage: data.stage,
        rating: data.rating ?? null,
        preparation: data.preparation ?? null,
        temperature: data.temperature ?? null,
        texture: data.texture ?? null,
        mealType: data.mealType ?? null,
        setting: data.setting ?? null,
        notes: data.notes ?? null,
        loggedBy: userId,
        occurredAt: resolveOccurredAt(data.occurredOn),
        createdAt: new Date(),
      });

      // Preserve the just-used child so a parent can log multiple
      // exposures in one session without re-tapping the child each time.
      // The form is the single source of truth for foodId/stage now —
      // reset() flows back to the watched values, so no parallel setState.
      reset({ childId: data.childId, foodId: '', stage: 'tolerate', occurredOn: '' });
      Alert.alert('Logged!', 'Food exposure saved successfully.', [
        { text: 'Log Another', style: 'default' },
        { text: 'Go Home', onPress: () => router.push('/(tabs)' as any) },
      ]);
    } catch (err) {
      console.error('Failed to save exposure:', err);
      Alert.alert('Error', 'Failed to save exposure. Please try again.');
    } finally {
      submitLatch.release();
      setSaving(false);
    }
  };

  const header = (
    <View style={styles.header}>
      <Text style={styles.title} accessibilityRole="header">Log Exposure</Text>
      <Text style={styles.subtitle}>Record a food interaction</Text>
    </View>
  );

  // A failed refresh for the same family keeps its (still correct) form.
  if (failedForScope) {
    return (
      <SafeAreaView style={styles.container}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.content}>
          {header}
          <EmptyState
            icon="⚠️"
            title="Couldn't Load"
            description="Your children and foods could not be read. Please try again."
            actionLabel="Try Again"
            onAction={loadData}
          />
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {header}

      {/* Step 1: Select Child */}
      <View style={styles.section}>
        <Text style={styles.sectionLabel}>Child</Text>
        <ChildSelector
          children={childrenList.map((c) => ({ id: c.id, name: c.name, avatarEmoji: c.avatarEmoji }))}
          selectedId={selectedChildId}
          onSelect={(id) => {
            selectChild(id);
            setValue('childId', id);
          }}
        />
        {/* Settings can delete the last child; ChildSelector renders nothing
            then, so without this the row is blank and Save's "Select a child"
            has nothing to select. */}
        {childrenList.length === 0 && (
          <Pressable
            onPress={() => router.push('/child/add')}
            style={styles.emptyCta}
            accessibilityRole="button"
            accessibilityLabel="Add a child to start logging exposures"
          >
            <Text style={styles.emptyCtaText}>
              No children yet — tap to add one →
            </Text>
          </Pressable>
        )}
        {errors.childId && <Text style={styles.error}>{errors.childId.message}</Text>}
      </View>

      {/* Step 2: Select Food */}
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionLabel}>Food</Text>
          <Pressable
            onPress={() => router.push('/food/add')}
            style={styles.addLinkHit}
            accessibilityRole="button"
            accessibilityLabel="Add new food"
          >
            <Text style={styles.addLink}>+ Add New</Text>
          </Pressable>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.foodGrid}>
          {foodsList.map((food) => (
            <Pressable
              key={food.id}
              style={[styles.foodChip, selectedFoodId === food.id && styles.foodChipSelected]}
              onPress={() => setValue('foodId', food.id, { shouldValidate: true })}
              accessibilityRole="button"
              accessibilityLabel={`Select ${food.name}`}
              accessibilityState={{ selected: selectedFoodId === food.id }}
            >
              <Text style={styles.foodChipText}>{food.name}</Text>
            </Pressable>
          ))}
        </ScrollView>
        {foodsList.length === 0 && (
          <Pressable
            onPress={() => router.push('/food/add')}
            style={styles.emptyCta}
            accessibilityRole="button"
            accessibilityLabel="Add foods to start logging exposures"
          >
            <Text style={styles.emptyCtaText}>
              No foods yet — tap to add your first one →
            </Text>
          </Pressable>
        )}
        {errors.foodId && <Text style={styles.error}>{errors.foodId.message}</Text>}
      </View>

      {/* Step 3: Select Stage */}
      <View style={styles.section}>
        <Text style={styles.sectionLabel}>Stage Reached</Text>
        <StageIndicator
          currentStage={selectedStage}
          onStageSelect={(stage) => setValue('stage', stage)}
          size="lg"
          interactive
        />
        <Text style={styles.stageDescription}>
          {STAGE_CONFIG[selectedStage].description}
        </Text>
      </View>

      {/* Step 4: Rating */}
      <View style={styles.section}>
        <Text style={styles.sectionLabel}>Acceptance Rating</Text>
        <Controller
          control={control}
          name="rating"
          render={({ field: { onChange, value } }) => (
            <RatingPicker value={value} onChange={onChange} />
          )}
        />
      </View>

      {/* Toggle Details */}
      <Pressable
        style={styles.detailsToggle}
        onPress={() => setShowDetails(!showDetails)}
        accessibilityRole="button"
        accessibilityLabel={showDetails ? 'Hide additional details' : 'Show additional details'}
        accessibilityState={{ expanded: showDetails }}
      >
        <Text style={styles.detailsToggleText}>
          {showDetails ? 'Hide Details' : 'Add More Details (optional)'}
        </Text>
      </Pressable>

      {/* Optional Details */}
      {showDetails && (
        <View style={styles.detailsSection}>
          {/* Meal Type */}
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Meal</Text>
            <Controller
              control={control}
              name="mealType"
              render={({ field: { onChange, value } }) => (
                <View style={styles.chipRow}>
                  {MEAL_TYPES.map((meal) => {
                    const label = meal.charAt(0).toUpperCase() + meal.slice(1);
                    return (
                      <Pressable
                        key={meal}
                        style={[styles.chip, value === meal && styles.chipSelected]}
                        onPress={() => onChange(value === meal ? undefined : meal)}
                        accessibilityRole="button"
                        accessibilityLabel={`Meal: ${label}`}
                        accessibilityState={{ selected: value === meal }}
                      >
                        <Text style={[styles.chipText, value === meal && styles.chipTextSelected]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            />
          </View>

          {/* Temperature */}
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Temperature</Text>
            <Controller
              control={control}
              name="temperature"
              render={({ field: { onChange, value } }) => (
                <View style={styles.chipRow}>
                  {TEMPERATURES.map((temp) => {
                    const label = temp.charAt(0).toUpperCase() + temp.slice(1);
                    return (
                      <Pressable
                        key={temp}
                        style={[styles.chip, value === temp && styles.chipSelected]}
                        onPress={() => onChange(value === temp ? undefined : temp)}
                        accessibilityRole="button"
                        accessibilityLabel={`Temperature: ${label}`}
                        accessibilityState={{ selected: value === temp }}
                      >
                        <Text style={[styles.chipText, value === temp && styles.chipTextSelected]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            />
          </View>

          {/* Texture */}
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Texture</Text>
            <Controller
              control={control}
              name="texture"
              render={({ field: { onChange, value } }) => (
                <View style={styles.chipRow}>
                  {TEXTURES.map((tex) => {
                    const label = tex.charAt(0).toUpperCase() + tex.slice(1);
                    const isSelected = value === tex;
                    return (
                      <Pressable
                        key={tex}
                        style={[styles.chip, isSelected && styles.chipSelected]}
                        onPress={() => onChange(isSelected ? undefined : tex)}
                        accessibilityRole="button"
                        accessibilityLabel={`Texture: ${label}`}
                        accessibilityState={{ selected: isSelected }}
                      >
                        <Text style={[styles.chipText, isSelected && styles.chipTextSelected]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            />
          </View>

          {/* Setting */}
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Setting</Text>
            <Controller
              control={control}
              name="setting"
              render={({ field: { onChange, value } }) => (
                <View style={styles.chipRow}>
                  {SETTINGS.map((setting) => {
                    const label = setting.charAt(0).toUpperCase() + setting.slice(1);
                    const isSelected = value === setting;
                    return (
                      <Pressable
                        key={setting}
                        style={[styles.chip, isSelected && styles.chipSelected]}
                        onPress={() => onChange(isSelected ? undefined : setting)}
                        accessibilityRole="button"
                        accessibilityLabel={`Setting: ${label}`}
                        accessibilityState={{ selected: isSelected }}
                      >
                        <Text style={[styles.chipText, isSelected && styles.chipTextSelected]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            />
          </View>

          {/* Date — blank means "now" */}
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Date</Text>
            <Controller
              control={control}
              name="occurredOn"
              render={({ field: { onChange, value } }) => (
                <TextInput
                  style={styles.textInput}
                  value={value}
                  onChangeText={onChange}
                  placeholder="YYYY-MM-DD (leave blank for now)"
                  placeholderTextColor={theme.colors.textTertiary}
                  maxLength={10}
                  autoCapitalize="none"
                  accessibilityLabel="Date (optional)"
                />
              )}
            />
            {errors.occurredOn && <Text style={styles.error}>{errors.occurredOn.message}</Text>}
          </View>

          {/* Notes */}
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Notes</Text>
            <Controller
              control={control}
              name="notes"
              render={({ field: { onChange, value } }) => (
                <TextInput
                  style={styles.textInput}
                  value={value}
                  onChangeText={onChange}
                  placeholder="How did it go? Any observations..."
                  placeholderTextColor={theme.colors.textTertiary}
                  multiline
                  numberOfLines={3}
                  maxLength={500}
                  accessibilityLabel="Notes (optional)"
                />
              )}
            />
          </View>
        </View>
      )}

      {/* Submit */}
      <View style={styles.submitSection}>
        <Button
          label="Save Exposure"
          onPress={handleSubmit(onSubmit, (formErrors) => {
            // The date field and its error live in the collapsible details,
            // and a typed date survives Hide Details. Reopen it, or Save
            // fails with nothing on screen saying why.
            if (formErrors.occurredOn) setShowDetails(true);
          })}
          loading={saving}
          disabled={saving}
          fullWidth
          size="lg"
          icon="✅"
        />
      </View>
    </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  content: {
    paddingBottom: theme.spacing.xxl * 2,
  },
  header: {
    paddingHorizontal: theme.spacing.md,
    paddingTop: 60,
    paddingBottom: theme.spacing.sm,
  },
  title: {
    fontSize: theme.fontSize.xxl,
    fontWeight: '800',
    color: theme.colors.text,
  },
  subtitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
    marginTop: 4,
  },
  section: {
    paddingHorizontal: theme.spacing.md,
    marginTop: theme.spacing.lg,
    gap: theme.spacing.sm,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionLabel: {
    fontSize: theme.fontSize.md,
    fontWeight: '600',
    color: theme.colors.text,
  },
  // A 44pt target for a one-line text link. The negative margin keeps it from
  // pushing the food chips down by the full extra height.
  addLinkHit: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    marginVertical: -theme.spacing.sm,
  },
  addLink: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: theme.colors.primaryStrong,
  },
  foodGrid: {
    gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  foodChip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  foodChipSelected: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primaryLight,
  },
  foodChipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.text,
    fontWeight: '500',
  },
  stageDescription: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
    fontStyle: 'italic',
    textAlign: 'center',
  },
  detailsToggle: {
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: theme.spacing.lg,
    paddingVertical: theme.spacing.sm,
  },
  detailsToggleText: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: theme.colors.primaryStrong,
  },
  detailsSection: {
    gap: theme.spacing.sm,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.sm,
  },
  chip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  chipSelected: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primaryLight,
  },
  chipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
  },
  chipTextSelected: {
    color: theme.colors.primaryStrong,
    fontWeight: '600',
  },
  hint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.textTertiary,
    fontStyle: 'italic',
  },
  emptyCta: {
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.primaryLight,
    borderWidth: 1,
    borderColor: theme.colors.primary,
    alignItems: 'center',
  },
  emptyCtaText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.primaryStrong,
    fontWeight: '600',
  },
  error: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.error,
  },
  textInput: {
    backgroundColor: theme.colors.inputBackground,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing.md,
    fontSize: theme.fontSize.md,
    color: theme.colors.text,
    borderWidth: 1,
    borderColor: theme.colors.border,
    minHeight: 80,
    textAlignVertical: 'top',
  },
  submitSection: {
    paddingHorizontal: theme.spacing.md,
    marginTop: theme.spacing.xl,
  },
}));
