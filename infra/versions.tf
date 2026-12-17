terraform {
  required_version = ">= 1.6.0"

  backend "s3" {
    bucket       = "alquimia-lms-terraform-state-876184158563"
    key          = "async-backend/terraform.tfstate"
    region       = "eu-west-1"
    encrypt      = true
    use_lockfile = true
  }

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
