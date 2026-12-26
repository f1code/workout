terraform {
  required_version = ">= 1.0"
  required_providers {
    scaleway = {
      source  = "scaleway/scaleway"
      version = "~> 2.0"
    }
  }
}

provider "scaleway" {
  region = "fr-par"
}

# Own project: Scaleway policies scope to a project, so another app's key
# cannot reach these backups.
resource "scaleway_account_project" "workout" {
  name = "workout"
}

resource "scaleway_object_bucket" "backups" {
  name       = "f1code-workout-backups"
  project_id = scaleway_account_project.workout.id

  lifecycle_rule {
    enabled = true
    expiration {
      days = 30
    }
  }
}

resource "scaleway_iam_application" "backup" {
  name = "workout-backup"
}

resource "scaleway_iam_policy" "backup" {
  name           = "workout-backup-write"
  application_id = scaleway_iam_application.backup.id

  rule {
    permission_set_names = ["ObjectStorageObjectsWrite"]
    project_ids          = [scaleway_account_project.workout.id]
  }
}

# Expires 2027-12-26, though we set no expiry. healthchecks.io alerts when uploads stop.
resource "scaleway_iam_api_key" "backup" {
  application_id     = scaleway_iam_application.backup.id
  default_project_id = scaleway_account_project.workout.id
  description        = "Workout backups from the VPS"
}

output "access_key" {
  value     = scaleway_iam_api_key.backup.access_key
  sensitive = true
}

output "secret_key" {
  value     = scaleway_iam_api_key.backup.secret_key
  sensitive = true
}
