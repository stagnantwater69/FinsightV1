import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Upload } from "lucide-react";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { BusinessProfileForm } from "../components/BusinessProfileForm";
import { FinancialPositionPanel } from "../components/FinancialPositionPanel";
import { AvatarUpload } from "../components/Avatar";
import { ButtonLink } from "../components/Button";
import { useToast } from "../components/Toast";
import { PageHead } from "../components/ui";
import { getErrorMessage } from "../lib/errors";
import { useUnsavedChangesWarning } from "../lib/navigationGuards";
import type { BusinessProfile, BusinessProfileInput } from "../lib/types";

export function BusinessProfileEditor({
  profile,
  returnToSelectedProfile = false,
}: {
  profile: BusinessProfile;
  returnToSelectedProfile?: boolean;
}) {
  const { updateProfile, uploadLogo } = useBusinessProfiles();
  const navigate = useNavigate();
  const toast = useToast();
  const [dirty, setDirty] = useState(false);
  const allowNavigation = useUnsavedChangesWarning(
    dirty,
    "Leave this business profile? Your unsaved changes will be lost.",
  );

  async function handleSubmit(input: BusinessProfileInput) {
    try {
      await updateProfile(profile.id, input);
      toast("Business profile updated");
      if (returnToSelectedProfile) {
        allowNavigation();
        navigate("/business-profiles", { replace: true });
      }
    } catch (err) {
      throw new Error(getErrorMessage(err));
    }
  }

  function handleCancel() {
    if (!returnToSelectedProfile) return;
    allowNavigation();
    navigate("/business-profiles", { replace: true });
  }

  return (
    <div className="w-full">
      <PageHead
        title="Business profile"
        subtitle="Settings apply to this business only."
        actions={
          <ButtonLink to="/business-profiles/all" variant="secondary" size="sm">
            View all businesses
          </ButtonLink>
        }
      />

      <BusinessProfileForm
        key={profile.id}
        profileId={profile.id}
        profileTimeZone={profile.timezone}
        submitLabel="Save changes"
        onCancel={handleCancel}
        onDirtyChange={setDirty}
        logo={
          <AvatarUpload
            photoUrl={profile.logoUrl}
            label={profile.name}
            changeLabel="Change logo"
            successMessage="Logo updated"
            size="xl"
            buttonIcon={<Upload size={16} aria-hidden />}
            helpText="JPEG, PNG, or WebP up to 5 MB. Logo changes save immediately."
            onUpload={(file) =>
              uploadLogo(profile.id, file).then(() => undefined)
            }
          />
        }
        initialValues={{
          name: profile.name,
          type: profile.type,
          availableFunds: profile.availableFunds,
          expectedMonthlyExpenses: profile.expectedMonthlyExpenses,
          operatingDays: profile.operatingDays,
          largeExpenseThresholdPercent: profile.largeExpenseThresholdPercent,
        }}
        onSubmit={handleSubmit}
        settingsAside={<FinancialPositionPanel profile={profile} />}
      />
    </div>
  );
}

export function EditBusinessProfile() {
  const { id } = useParams<{ id: string }>();
  const { profiles } = useBusinessProfiles();
  const profile = profiles.find((candidate) => candidate.id === Number(id));

  if (!profile) {
    return <p className="text-sm text-ink-500">Business profile not found.</p>;
  }

  return (
    <BusinessProfileEditor
      key={profile.id}
      profile={profile}
      returnToSelectedProfile
    />
  );
}
