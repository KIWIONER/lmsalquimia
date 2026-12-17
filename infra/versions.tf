terraform {
  required_version = ">= 1.6.0"

  # ============================================================================
  # Migración recomendada de estado remoto (descomentar tras crear bucket + KMS):
  # 1. Crear bucket S3 privado con versionado y cifrado KMS.
  # 2. Descomentar este bloque y ejecutar: terraform init -migrate-state
  # 3. Eliminar infra/terraform.tfstate* locales tras verificar el estado remoto.
  #
  # backend "s3" {
  #   bucket       = "alquimia-lms-terraform-state"
  #   key          = "async-backend/terraform.tfstate"
  #   region       = "eu-west-1"
  #   encrypt      = true
  #   kms_key_id   = "alias/alquimia-terraform-state"
  #   use_lockfile = true
  # }
  # ============================================================================

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = var.project_name
      Environment = var.environment
      ManagedBy   = "Terraform"
      Component   = "AsyncBackend"
    }
  }
}
